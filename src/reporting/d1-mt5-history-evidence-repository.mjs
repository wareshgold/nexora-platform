import { stableSerializeMt5RawDeal } from "./mt5-history-adapter.mjs";

function isExactGoldSymbol(value) { return typeof value === "string" && /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i.test(value); }

function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function optionalJson(value) {
  return value == null ? null : JSON.stringify(value);
}

/**
 * D1 persistence for immutable raw MT5 deal evidence.
 *
 * No MT5 connection, trading API, position accounting, lifecycle classification,
 * report generation, Worker routing, or Telegram integration is performed here.
 * Ingestion is replay-safe: each deal is inserted once per broker/account namespace;
 * changed payloads are appended to a separate conflict table and never overwrite it.
 */
export class D1Mt5HistoryEvidenceRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new TypeError("D1 database binding with prepare required");
    }
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async ingestBatch(batch) {
    if (!batch || typeof batch !== "object" || Array.isArray(batch) ||
        !["OK_WITH_ROWS", "OK_EMPTY", "SOURCE_ERROR"].includes(batch.status) ||
        !Array.isArray(batch.rows) || !Array.isArray(batch.quarantinedRows)) {
      throw new TypeError("invalid_history_batch");
    }
    if (batch.status === "SOURCE_ERROR") {
      return Object.freeze({
        accepted: false, reason: batch.reason ?? "SOURCE_ERROR",
        inserted: 0, duplicates: 0, conflicts: 0,
        quarantined: batch.quarantinedRows.length,
      });
    }
    if (!batch.account || !batch.symbol) throw new TypeError("history_batch_metadata_missing");

    const serverNamespace = requiredString(batch.account.serverNamespace, "server_namespace", 160);
    const accountFingerprint = requiredString(batch.account.accountFingerprint, "account_fingerprint", 128);
    if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
    const accountCurrency = requiredString(batch.account.currency, "account_currency", 3);
    if (!/^[A-Z]{3}$/.test(accountCurrency)) throw new TypeError("invalid_account_currency");
    const symbolName = requiredString(batch.symbol.name, "symbol_name", 64);
    if (!isExactGoldSymbol(symbolName)) throw new TypeError("exact_xauusd_symbol_required");
    const queryJson = optionalJson(batch.query);
    const terminalJson = optionalJson(batch.terminal);
    const now = this.now();
    if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) throw new TypeError("invalid_repository_clock");

    let inserted = 0;
    let duplicates = 0;
    let conflicts = 0;

    for (const item of batch.rows) {
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          !item.rawDeal || typeof item.rawDeal !== "object" || Array.isArray(item.rawDeal) ||
          !Number.isSafeInteger(item.rawDeal.ticket) || item.rawDeal.ticket <= 0 ||
          item.rawDeal.symbol !== symbolName) {
        throw new TypeError("invalid_adapted_deal_row");
      }
      const dealTicket = item.rawDeal.ticket;
      const rawDealJson = stableSerializeMt5RawDeal(item.rawDeal);
      const rawDealSha256 = await sha256Hex(rawDealJson);
      const sourceTime = Number.isSafeInteger(item.rawDeal.time) ? item.rawDeal.time : null;
      const sourceTimeMsc = Number.isSafeInteger(item.rawDeal.time_msc) ? item.rawDeal.time_msc : null;

      const write = await this.db.prepare(
        `INSERT OR IGNORE INTO mt5_history_deal_evidence
          (server_namespace,account_fingerprint,account_currency,symbol_name,deal_ticket,
           source_time,source_time_msc,raw_deal_json,raw_deal_sha256,
           source_query_json,terminal_metadata_json,first_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(
        serverNamespace, accountFingerprint, accountCurrency, symbolName, dealTicket,
        sourceTime, sourceTimeMsc, rawDealJson, rawDealSha256,
        queryJson, terminalJson, now,
      ).run();

      const existing = await this.db.prepare(
        `SELECT raw_deal_sha256 FROM mt5_history_deal_evidence
         WHERE server_namespace=? AND account_fingerprint=? AND deal_ticket=?`,
      ).bind(serverNamespace, accountFingerprint, dealTicket).first();
      if (!existing) throw new Error("mt5_history_evidence_insert_missing");

      if (existing.raw_deal_sha256 === rawDealSha256) {
        if (Number(write?.meta?.changes ?? 0) > 0) inserted += 1;
        else duplicates += 1;
        continue;
      }

      await this.db.prepare(
        `INSERT OR IGNORE INTO mt5_history_deal_conflicts
          (server_namespace,account_fingerprint,deal_ticket,existing_sha256,
           incoming_sha256,incoming_raw_deal_json,reason_code,detected_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      ).bind(
        serverNamespace, accountFingerprint, dealTicket, existing.raw_deal_sha256,
        rawDealSha256, rawDealJson, "CONFLICTING_DUPLICATE_PAYLOAD", now,
      ).run();
      conflicts += 1;
    }

    return Object.freeze({
      accepted: true,
      complete: batch.complete === true && conflicts === 0,
      inserted,
      duplicates,
      conflicts,
      quarantined: batch.quarantinedRows.length,
    });
  }

  async listBySymbolInterval(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("invalid_history_lookup");
    }
    const serverNamespace = requiredString(input.serverNamespace, "server_namespace", 160);
    const accountFingerprint = requiredString(input.accountFingerprint, "account_fingerprint", 128);
    const symbolName = requiredString(input.symbolName, "symbol_name", 64);
    if (input.timeBasisVerified !== true) throw new TypeError("history_time_basis_not_verified");
    if (!Number.isSafeInteger(input.fromEpochSeconds) || !Number.isSafeInteger(input.toEpochSeconds) ||
        input.fromEpochSeconds < 0 || input.toEpochSeconds <= input.fromEpochSeconds) {
      throw new TypeError("invalid_history_interval");
    }
    const result = await this.db.prepare(
      `SELECT server_namespace,account_fingerprint,account_currency,symbol_name,
              deal_ticket,source_time,source_time_msc,raw_deal_json,raw_deal_sha256,
              source_query_json,terminal_metadata_json,first_seen_at
       FROM mt5_history_deal_evidence
       WHERE server_namespace=? AND account_fingerprint=? AND symbol_name=?
         AND source_time>=? AND source_time<?
       ORDER BY source_time,deal_ticket`,
    ).bind(
      serverNamespace, accountFingerprint, symbolName,
      input.fromEpochSeconds, input.toEpochSeconds,
    ).all();
    return Object.freeze((result.results ?? []).map((row) => Object.freeze({
      ...row,
      rawDeal: JSON.parse(row.raw_deal_json),
      sourceQuery: row.source_query_json == null ? null : JSON.parse(row.source_query_json),
      terminalMetadata: row.terminal_metadata_json == null ? null : JSON.parse(row.terminal_metadata_json),
    })));
  }
}
