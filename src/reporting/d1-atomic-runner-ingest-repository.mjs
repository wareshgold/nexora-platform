import { adaptRunnerLifecycleEvents } from "./runner-lifecycle-event-adapter.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const MAX_RECORDS = 500;
const MAX_STATEMENTS = 1500;

function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function requiredString(value, name, max) {
  if (typeof value !== "string" || !value || value.trim() !== value || value.length > max) {
    throw new TypeError("invalid_" + name);
  }
  return value;
}
function integer(value, name) {
  if (!Number.isSafeInteger(value) || value < 0) throw new TypeError("invalid_" + name);
  return value;
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (record(value)) return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function decodeBase64(value) {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new TypeError("invalid_raw_record_base64");
  }
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}
function d1Changes(result) {
  return Number(result?.meta?.changes ?? 0);
}
function receiptShape(row) {
  return {
    batchId: row.batch_id,
    payloadSha256: row.payload_sha256,
    serverNamespace: row.server_namespace,
    accountFingerprint: row.account_fingerprint,
    sourceIdentity: row.source_identity,
    framingMode: row.framing_mode,
    startOffset: row.byte_start,
    endOffset: row.byte_end,
    sourceReceived: row.source_received,
    sourceAccepted: row.source_accepted,
    sourceQuarantined: row.source_quarantined,
    sourceRecordsInserted: row.source_records_inserted,
    sourceRecordsDuplicated: row.source_records_duplicated,
    projectionsInserted: row.projections_inserted,
    projectionsDuplicated: row.projections_duplicated,
    quarantinesInserted: row.quarantines_inserted,
    quarantinesDuplicated: row.quarantines_duplicated,
    conflicts: row.conflicts,
  };
}

/**
 * Atomic source-evidence writer for the V3.1 JSONL relay contract.
 * All accepted projections, raw source rows, quarantine rows and the receipt
 * are committed in one D1 batch. This module does not enable a route or Worker.
 */
export class D1AtomicRunnerIngestRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
      throw new TypeError("D1_binding_with_prepare_and_batch_required");
    }
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.maxRecords = options.maxRecords ?? MAX_RECORDS;
    this.maxStatements = options.maxStatements ?? MAX_STATEMENTS;
    if (!Number.isSafeInteger(this.maxRecords) || this.maxRecords < 1 || this.maxRecords > MAX_RECORDS ||
        !Number.isSafeInteger(this.maxStatements) || this.maxStatements < 4 || this.maxStatements > MAX_STATEMENTS) {
      throw new TypeError("invalid_atomic_ingest_limits");
    }
  }

  async ingest(batch) {
    if (!record(batch) || !record(batch.account) || !record(batch.relay) ||
        !Array.isArray(batch.sourceRecords)) throw new TypeError("invalid_atomic_runner_batch");
    const serverNamespace = requiredString(batch.account.serverNamespace, "server_namespace", 160);
    const accountFingerprint = requiredString(batch.account.accountFingerprint, "account_fingerprint", 128);
    if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
    const batchId = requiredString(batch.relay.batchId, "batch_id", 64);
    const payloadSha256 = requiredString(batch.payloadSha256, "payload_sha256", 64);
    if (!SHA256.test(batchId) || !SHA256.test(payloadSha256)) throw new TypeError("invalid_batch_or_payload_digest");
    const sourceIdentity = requiredString(batch.relay.sourceIdentity, "source_identity", 256);
    if (batch.relay.protocolVersion !== 1 || batch.relay.framingMode !== "JSONL") {
      throw new TypeError("unsupported_runner_relay_protocol");
    }
    const byteStart = integer(batch.relay.startOffset, "start_offset");
    const byteEnd = integer(batch.relay.endOffset, "end_offset");
    if (byteEnd <= byteStart || batch.sourceRecords.length < 1 || batch.sourceRecords.length > this.maxRecords) {
      throw new TypeError("invalid_source_range_or_record_count");
    }

    const now = this.now();
    if (typeof now !== "string" || !Number.isFinite(Date.parse(now))) throw new TypeError("invalid_repository_clock");

    const existingReceipt = await this.db.prepare(
      "SELECT * FROM runner_ingest_batch_receipts WHERE batch_id=?"
    ).bind(batchId).first();
    if (existingReceipt) {
      const same = existingReceipt.payload_sha256 === payloadSha256 &&
        existingReceipt.server_namespace === serverNamespace &&
        existingReceipt.account_fingerprint === accountFingerprint &&
        existingReceipt.source_identity === sourceIdentity &&
        existingReceipt.framing_mode === "JSONL" &&
        existingReceipt.byte_start === byteStart && existingReceipt.byte_end === byteEnd;
      if (same) return Object.freeze({ state: "ALREADY_COMMITTED", complete: true, receipt: receiptShape(existingReceipt) });
      await this.db.prepare(`INSERT OR IGNORE INTO runner_ingest_batch_conflicts
        (batch_id,existing_payload_sha256,incoming_payload_sha256,incoming_source_identity,
         incoming_byte_start,incoming_byte_end,reason_code,detected_at)
        VALUES (?,?,?,?,?,?,?,?)`).bind(batchId, existingReceipt.payload_sha256, payloadSha256,
        sourceIdentity, byteStart, byteEnd, "BATCH_ID_PAYLOAD_MISMATCH", now).run();
      throw new Error("batch_id_reused_with_different_identity_or_payload");
    }

    const prior = await this.db.prepare(`SELECT MAX(byte_end) AS cursor FROM runner_ingest_batch_receipts
      WHERE server_namespace=? AND account_fingerprint=? AND source_identity=?`)
      .bind(serverNamespace, accountFingerprint, sourceIdentity).first();
    const expectedStart = prior?.cursor == null ? 0 : Number(prior.cursor);
    if (byteStart !== expectedStart) throw new Error("source_cursor_discontinuity");

    const prepared = [];
    let cursor = byteStart;
    for (let index = 0; index < batch.sourceRecords.length; index += 1) {
      const item = batch.sourceRecords[index];
      if (!record(item)) throw new TypeError("invalid_source_record:" + index);
      const start = integer(item.byteStart, "record_byte_start");
      const end = integer(item.byteEnd, "record_byte_end");
      if (start !== cursor || end <= start || end > byteEnd) throw new Error("source_records_not_contiguous_ordered");
      const rawBytes = decodeBase64(item.rawRecordBase64);
      if (rawBytes.byteLength !== end - start) throw new Error("source_record_byte_length_mismatch");
      const rawSha = requiredString(item.rawRecordSha256, "raw_record_sha256", 64);
      if (!SHA256.test(rawSha) || await sha256Hex(rawBytes) !== rawSha) throw new Error("source_record_digest_mismatch");
      if (rawBytes[rawBytes.byteLength - 1] !== 0x0a) throw new Error("source_record_must_be_lf_terminated");
      let parsedFromBytes = null;
      let jsonParsed = false;
      try {
        const lineBytes = rawBytes.slice(0, rawBytes.byteLength - 1);
        const contentBytes = lineBytes.length > 0 && lineBytes[lineBytes.length - 1] === 0x0d
          ? lineBytes.slice(0, lineBytes.length - 1) : lineBytes;
        parsedFromBytes = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(contentBytes));
        jsonParsed = true;
      } catch { jsonParsed = false; }
      const hasEvent = record(item.event);
      if (jsonParsed && record(parsedFromBytes) && (!hasEvent || stableJson(item.event) !== stableJson(parsedFromBytes))) {
        throw new Error("parsed_event_does_not_match_source_bytes");
      }
      if ((!jsonParsed || !record(parsedFromBytes)) && hasEvent) throw new Error("unverified_parsed_event_for_source_bytes");
      const parsedLine = jsonParsed && record(parsedFromBytes) ? parsedFromBytes : null;
      const adapted = parsedLine ? adaptRunnerLifecycleEvents([parsedLine]) : null;
      const accepted = Boolean(adapted && adapted.events.length === 1 && adapted.quarantined.length === 0);
      const requestedDisposition = accepted ? "ACCEPTED_PROJECTION" : "QUARANTINED";
      if (item.disposition !== requestedDisposition) throw new Error("source_record_disposition_mismatch");
      const eventType = hasEvent && typeof parsedLine.event === "string" ? parsedLine.event.slice(0, 80) : null;
      const rawEventJson = accepted ? stableJson(parsedLine) : null;
      const eventSha = accepted ? await sha256Hex(new TextEncoder().encode(rawEventJson)) : null;
      const symbolName = accepted ? requiredString(parsedLine.symbol, "symbol_name", 64) : null;
      const sourceTsUtc = accepted && parsedLine.ts_utc != null ? requiredString(parsedLine.ts_utc, "source_ts_utc", 80) : null;
      const signalId = accepted && parsedLine.signal_id != null ? requiredString(parsedLine.signal_id, "signal_id", 256) : null;
      const positiveTicket = (value, name) => { if (value == null) return null; if (!Number.isSafeInteger(value) || value <= 0) throw new TypeError("invalid_" + name); return value; };
      const orderTicket = accepted ? positiveTicket(parsedLine.order, "order_ticket") : null;
      const positionTicket = accepted ? positiveTicket(parsedLine.position ?? parsedLine.position_id, "position_ticket") : null;
      const dealTicket = accepted ? positiveTicket(parsedLine.deal, "deal_ticket") : null;
      const reasonCode = requiredString(item.reasonCode ?? (accepted ? "ACCEPTED" : "SOURCE_RECORD_QUARANTINED"),
        "quarantine_reason_code", 96);
      const reasonDetailJson = item.reasonDetail == null ? null : stableJson(item.reasonDetail);
      prepared.push({ start, end, rawBytes, rawSha, accepted, eventType, rawEventJson, eventSha, symbolName, sourceTsUtc, signalId, orderTicket, positionTicket, dealTicket, reasonCode, reasonDetailJson });
      cursor = end;
    }
    if (cursor !== byteEnd) throw new Error("source_records_do_not_cover_batch_range");

    const statementCount = prepared.reduce((count, item) => count + (item.accepted ? 2 : 2), 1);
    if (statementCount > this.maxStatements) throw new Error("atomic_batch_statement_limit_exceeded");

    const overlap = await this.db.prepare(`SELECT byte_start,byte_end,raw_record_sha256 FROM runner_source_record_evidence
      WHERE server_namespace=? AND account_fingerprint=? AND source_identity=?
        AND byte_start < ? AND byte_end > ? LIMIT 1`)
      .bind(serverNamespace, accountFingerprint, sourceIdentity, byteEnd, byteStart).first();
    if (overlap) {
      const incoming = prepared.find((item) => item.start < overlap.byte_end && item.end > overlap.byte_start);
      if (incoming && incoming.start === overlap.byte_start && incoming.end === overlap.byte_end &&
          incoming.rawSha !== overlap.raw_record_sha256) {
        await this.db.prepare(`INSERT OR IGNORE INTO runner_source_record_conflicts
          (server_namespace,account_fingerprint,source_identity,byte_start,byte_end,existing_sha256,
           incoming_sha256,incoming_raw_record_bytes,batch_id,reason_code,detected_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?)`).bind(serverNamespace, accountFingerprint, sourceIdentity,
          incoming.start, incoming.end, overlap.raw_record_sha256, incoming.rawSha, incoming.rawBytes,
          batchId, "SOURCE_RANGE_PAYLOAD_MISMATCH", now).run();
      }
      throw new Error("source_range_overlap_or_replay_conflict");
    }

    const seenProjectionHashes = new Set();
    for (const item of prepared) {
      if (!item.accepted) continue;
      const priorProjection = await this.db.prepare("SELECT id FROM runner_lifecycle_event_evidence WHERE server_namespace=? AND account_fingerprint=? AND event_sha256=?").bind(serverNamespace, accountFingerprint, item.eventSha).first();
      item.projectionDuplicate = Boolean(priorProjection) || seenProjectionHashes.has(item.eventSha);
      seenProjectionHashes.add(item.eventSha);
    }

    const statements = [];
    const quarantineIndexes = [];
    for (const item of prepared) {
      if (item.accepted) {
        statements.push(this.db.prepare(`INSERT OR IGNORE INTO runner_lifecycle_event_evidence
          (server_namespace,account_fingerprint,symbol_name,event_type,source_ts_utc,signal_id,
           order_ticket,position_ticket,deal_ticket,event_sha256,raw_event_json,first_seen_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
          .bind(serverNamespace, accountFingerprint, item.symbolName, item.eventType, item.sourceTsUtc,
            item.signalId, item.orderTicket, item.positionTicket, item.dealTicket,
            item.eventSha, item.rawEventJson, now));
      }
      const projectionSubquery = item.accepted
        ? "(SELECT id FROM runner_lifecycle_event_evidence WHERE server_namespace=? AND account_fingerprint=? AND event_sha256=?)"
        : "NULL";
      const sourceSql = `INSERT INTO runner_source_record_evidence
        (server_namespace,account_fingerprint,source_identity,framing_mode,byte_start,byte_end,
         raw_record_bytes,raw_record_sha256,event_type,disposition,projection_evidence_id,batch_id,first_seen_at)
        VALUES (?,?,?,?,?,?,?,?,?,? ,${projectionSubquery},?,?)`;
      const sourceValues = [serverNamespace, accountFingerprint, sourceIdentity, "JSONL", item.start, item.end,
        item.rawBytes, item.rawSha, item.eventType, item.accepted ? "ACCEPTED_PROJECTION" : "QUARANTINED"];
      if (item.accepted) sourceValues.push(serverNamespace, accountFingerprint, item.eventSha);
      sourceValues.push(batchId, now);
      statements.push(this.db.prepare(sourceSql).bind(...sourceValues));
      if (!item.accepted) {
        statements.push(this.db.prepare(`INSERT INTO runner_source_record_quarantine
          (source_record_id,reason_code,reason_detail_json,quarantined_at)
          VALUES ((SELECT id FROM runner_source_record_evidence WHERE batch_id=? AND byte_start=? AND byte_end=?),?,?,?)`)
          .bind(batchId, item.start, item.end, item.reasonCode, item.reasonDetailJson, now));
        quarantineIndexes.push(statements.length - 1);
      }
    }

    const acceptedCount = prepared.filter((item) => item.accepted).length;
    const quarantinedCount = prepared.length - acceptedCount;
    const projectionsDuplicated = prepared.filter((item) => item.accepted && item.projectionDuplicate).length;
    const projectionsInserted = acceptedCount - projectionsDuplicated;
    const receiptInsertIndex = statements.length;
    statements.push(this.db.prepare(`INSERT INTO runner_ingest_batch_receipts
      (batch_id,payload_sha256,server_namespace,account_fingerprint,source_identity,framing_mode,
       byte_start,byte_end,source_received,source_accepted,source_quarantined,
       source_records_inserted,source_records_duplicated,projections_inserted,projections_duplicated,
       quarantines_inserted,quarantines_duplicated,conflicts,committed_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(
        batchId, payloadSha256, serverNamespace, accountFingerprint, sourceIdentity, "JSONL",
        byteStart, byteEnd, prepared.length, acceptedCount, quarantinedCount,
        prepared.length, 0, projectionsInserted, projectionsDuplicated, quarantinedCount, 0, 0, now));

    const results = await this.db.batch(statements);
    if (!Array.isArray(results) || results.length !== statements.length) throw new Error("atomic_batch_result_shape_invalid");
    const committed = await this.db.prepare("SELECT * FROM runner_ingest_batch_receipts WHERE batch_id=?").bind(batchId).first();
    if (!committed || committed.payload_sha256 !== payloadSha256 || committed.byte_start !== byteStart ||
        committed.byte_end !== byteEnd || committed.source_received !== prepared.length) {
      throw new Error("atomic_batch_receipt_postcondition_failed");
    }
    return Object.freeze({ state: "COMMITTED", complete: true, receipt: receiptShape(committed) });
  }
}
