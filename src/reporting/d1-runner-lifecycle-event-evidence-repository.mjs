import { adaptRunnerLifecycleEvents, correlateRunnerLifecycleEvents } from "./runner-lifecycle-event-adapter.mjs";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}
function nullablePositiveInteger(value, field) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid_" + field);
  return value;
}
function isGoldSymbol(value) {
  return typeof value === "string" && /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i.test(value);
}
async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Append-only D1 evidence repository for Runner lifecycle JSON events.
 * No lifecycle interpretation, aggregation, MT5 access, Worker route, or publication.
 */
export class D1RunnerLifecycleEventEvidenceRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function") throw new TypeError("D1_database_binding_required");
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async ingestBatch(batch) {
    if (!isRecord(batch) || !Array.isArray(batch.events) ||
        !isRecord(batch.account) || !["OK", "PARTIAL", "QUARANTINED"].includes(batch.status)) {
      throw new TypeError("invalid_runner_event_batch");
    }
    const serverNamespace = requiredString(batch.account.serverNamespace, "server_namespace", 160);
    const accountFingerprint = requiredString(batch.account.accountFingerprint, "account_fingerprint", 128);
    if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
    const now = this.now();
    if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) throw new TypeError("invalid_repository_clock");

    let inserted = 0, duplicates = 0, conflicts = 0;
    for (const event of batch.events) {
      if (!isRecord(event) || !isRecord(event.rawEvent)) throw new TypeError("invalid_runner_event");
      const raw = event.rawEvent;
      const symbolName = requiredString(raw.symbol, "symbol_name", 64);
      if (!isGoldSymbol(symbolName)) throw new TypeError("exact_xauusd_symbol_required");
      const eventType = requiredString(raw.event, "event_type", 80);
      if (event.eventType !== eventType || event.symbol !== symbolName) throw new TypeError("runner_event_projection_mismatch");
      const signalId = raw.signal_id == null ? null : requiredString(raw.signal_id, "signal_id", 256);
      const orderTicket = raw.order == null ? null : nullablePositiveInteger(raw.order, "order_ticket");
      const positionRaw = raw.position ?? raw.position_id ?? null;
      const positionTicket = positionRaw == null ? null : nullablePositiveInteger(positionRaw, "position_ticket");
      const dealTicket = raw.deal == null ? null : nullablePositiveInteger(raw.deal, "deal_ticket");
      const sourceTsUtc = raw.ts_utc == null ? null : requiredString(raw.ts_utc, "source_ts_utc", 80);
      const rawEventJson = stableJson(raw);
      const eventSha256 = await sha256Hex(rawEventJson);

      const write = await this.db.prepare(
        `INSERT OR IGNORE INTO runner_lifecycle_event_evidence
          (server_namespace,account_fingerprint,symbol_name,event_type,source_ts_utc,
           signal_id,order_ticket,position_ticket,deal_ticket,event_sha256,raw_event_json,first_seen_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).bind(serverNamespace, accountFingerprint, symbolName, eventType, sourceTsUtc,
        signalId, orderTicket, positionTicket, dealTicket, eventSha256, rawEventJson, now).run();

      const existing = await this.db.prepare(
        `SELECT raw_event_json FROM runner_lifecycle_event_evidence
         WHERE server_namespace=? AND account_fingerprint=? AND event_sha256=?`,
      ).bind(serverNamespace, accountFingerprint, eventSha256).first();
      if (!existing) throw new Error("runner_event_evidence_insert_missing");
      if (existing.raw_event_json === rawEventJson) {
        if (Number(write?.meta?.changes ?? 0) > 0) inserted += 1;
        else duplicates += 1;
        continue;
      }
      await this.db.prepare(
        `INSERT OR IGNORE INTO runner_lifecycle_event_conflicts
          (server_namespace,account_fingerprint,event_sha256,existing_raw_event_json,
           incoming_raw_event_json,reason_code,detected_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).bind(serverNamespace, accountFingerprint, eventSha256, existing.raw_event_json,
        rawEventJson, "EVENT_HASH_PAYLOAD_MISMATCH", now).run();
      conflicts += 1;
    }

    return Object.freeze({
      accepted: batch.status !== "QUARANTINED" || batch.events.length > 0,
      complete: batch.status === "OK" && conflicts === 0,
      inserted, duplicates, conflicts,
      quarantined: Array.isArray(batch.quarantined) ? batch.quarantined.length : 0,
    });
  }

  async listBySignal(input) {
    if (!isRecord(input)) throw new TypeError("invalid_runner_event_lookup");
    const serverNamespace = requiredString(input.serverNamespace, "server_namespace", 160);
    const accountFingerprint = requiredString(input.accountFingerprint, "account_fingerprint", 128);
    if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
    const signalId = requiredString(input.signalId, "signal_id", 256);
    const result = await this.db.prepare(
      `SELECT * FROM runner_lifecycle_event_evidence
       WHERE server_namespace=? AND account_fingerprint=?
       ORDER BY source_ts_utc,id
       LIMIT 5001`,
    ).bind(serverNamespace, accountFingerprint).all();
    const rows = result.results ?? [];
    if (rows.length > 5000) return Object.freeze({ status: "QUERY_LIMIT_EXCEEDED", events: Object.freeze([]) });
    const adapted = adaptRunnerLifecycleEvents(rows.map((row) => JSON.parse(row.raw_event_json)));
    const correlation = correlateRunnerLifecycleEvents(adapted);
    const group = correlation.groups.find((item) => item.signalId === signalId);
    if (group) {
      return Object.freeze({
        status: "LINKED",
        events: Object.freeze(group.eventIndexes.map((index) => Object.freeze({
          ...rows[index], rawEvent: JSON.parse(rows[index].raw_event_json),
        }))),
      });
    }
    const ambiguous = correlation.groups.find((item) =>
      item.status === "AMBIGUOUS_SIGNAL_LINK" && item.conflictingSignalIds.includes(signalId));
    if (ambiguous) return Object.freeze({ status: "AMBIGUOUS", events: Object.freeze([]) });
    return Object.freeze({ status: "NO_LINK", events: Object.freeze([]) });
  }
}
