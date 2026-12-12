import { adaptV31RunnerSignalCandidates } from "../signals/v31-runner-signal-adapter.mjs";

const SHA256 = /^[a-f0-9]{64}$/;

function required(value, name, max) {
  if (typeof value !== "string" || !value || value.trim() !== value || value.length > max) {
    throw new TypeError("invalid_" + name);
  }
  return value;
}

function asBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  throw new TypeError("source_record_blob_type_invalid");
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function parseSourceRecord(bytes) {
  if (bytes.length < 2 || bytes[bytes.length - 1] !== 0x0a) {
    throw new Error("committed_source_record_not_lf_terminated");
  }
  let content = bytes.subarray(0, bytes.length - 1);
  if (content.length && content[content.length - 1] === 0x0d) content = content.subarray(0, content.length - 1);
  let event;
  try { event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(content)); }
  catch { throw new Error("committed_source_record_json_invalid"); }
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("committed_source_record_must_be_object");
  }
  return event;
}

/**
 * Read-only projection from an already committed atomic-ingest batch.
 * Raw source evidence remains QUARANTINED under the lifecycle allowlist when
 * CANDIDATE/ORDER_RESULT are not lifecycle events. This function does not
 * rewrite that disposition; it creates an ephemeral signal-candidate view.
 */
export async function projectV31SignalCandidatesFromCommittedBatch(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_database_required");
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("projection_input_required");
  const batchId = required(input.batchId, "batch_id", 64);
  const serverNamespace = required(input.serverNamespace, "server_namespace", 160);
  const accountFingerprint = required(input.accountFingerprint, "account_fingerprint", 128);
  const sourceIdentity = required(input.sourceIdentity, "source_identity", 256);
  if (!SHA256.test(batchId) || !/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) {
    throw new TypeError("invalid_projection_identity");
  }

  const receipt = await db.prepare(`SELECT batch_id, server_namespace, account_fingerprint, source_identity,
      framing_mode, byte_start, byte_end, source_received, source_accepted, source_quarantined, conflicts
    FROM runner_ingest_batch_receipts WHERE batch_id=?`)
    .bind(batchId).first();
  if (!receipt || receipt.server_namespace !== serverNamespace ||
      receipt.account_fingerprint !== accountFingerprint || receipt.source_identity !== sourceIdentity ||
      receipt.framing_mode !== "JSONL" || receipt.conflicts !== 0 ||
      receipt.source_received !== receipt.source_accepted + receipt.source_quarantined) {
    throw new Error("committed_batch_receipt_missing_or_mismatched");
  }

  const rowsResult = await db.prepare(`SELECT id, byte_start, byte_end, raw_record_bytes,
      raw_record_sha256, event_type, disposition, batch_id
    FROM runner_source_record_evidence
    WHERE batch_id=? AND server_namespace=? AND account_fingerprint=? AND source_identity=?
    ORDER BY byte_start ASC`)
    .bind(batchId, serverNamespace, accountFingerprint, sourceIdentity).all();
  const rows = rowsResult?.results;
  if (!Array.isArray(rows) || rows.length !== receipt.source_received || rows.length < 1) {
    throw new Error("committed_source_record_count_mismatch");
  }

  let cursor = receipt.byte_start;
  const events = [];
  const evidence = [];
  for (const row of rows) {
    if (row.batch_id !== batchId || !Number.isSafeInteger(row.byte_start) ||
        !Number.isSafeInteger(row.byte_end) || row.byte_start !== cursor || row.byte_end <= row.byte_start) {
      throw new Error("committed_source_record_range_invalid");
    }
    const bytes = asBytes(row.raw_record_bytes);
    if (bytes.byteLength !== row.byte_end - row.byte_start ||
        typeof row.raw_record_sha256 !== "string" || !SHA256.test(row.raw_record_sha256) ||
        await sha256Hex(bytes) !== row.raw_record_sha256) {
      throw new Error("committed_source_record_digest_mismatch");
    }
    const event = parseSourceRecord(bytes);
    if (typeof event.event === "string" && row.event_type !== event.event.slice(0, 80)) {
      throw new Error("committed_source_event_type_mismatch");
    }
    events.push(event);
    evidence.push(Object.freeze({
      sourceRecordId: row.id,
      byteStart: row.byte_start,
      byteEnd: row.byte_end,
      rawRecordSha256: row.raw_record_sha256,
      eventType: row.event_type,
      disposition: row.disposition,
    }));
    cursor = row.byte_end;
  }
  if (cursor !== receipt.byte_end) throw new Error("committed_source_batch_range_mismatch");

  const adapted = adaptV31RunnerSignalCandidates(events);
  const signals = adapted.signals.map((signal) => Object.freeze({
    ...signal,
    sourceEvidence: Object.freeze((signal.sourceIndexes ?? []).map((index) => evidence[index])),
  }));
  return Object.freeze({
    schema: "nexora-v31-persisted-signal-projection-v1",
    mode: "READ_ONLY_PROJECTION_NO_PUBLICATION",
    batchId,
    sourceIdentity,
    sourceRecordCount: rows.length,
    sourceQuarantinedCount: receipt.source_quarantined,
    adapter: adapted,
    signals: Object.freeze(signals),
    publicationAuthorized: false,
    publishNotification: false,
  });
}
