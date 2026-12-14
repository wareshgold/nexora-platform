import test from "node:test";
import assert from "node:assert/strict";
import { projectV31SignalCandidatesFromCommittedBatch } from "../../src/reporting/d1-v31-persisted-signal-projection.mjs";

const encoder = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((v) => v.toString(16).padStart(2, "0")).join("");
async function digest(bytes) { return hex(await crypto.subtle.digest("SHA-256", bytes)); }
const identity = {
  batchId: "a".repeat(64),
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "b".repeat(64),
  sourceIdentity: "runner-file:fixture-01",
};
function candidate() {
  return { event: "CANDIDATE", symbol: "XAUUSD.ecn", ts_utc: "2026-12-12T07:00:00.000Z",
    signal_id: "fixture:BUY", execution_semantics: "PENDING_LIMIT_RESEARCH",
    candidate: { signal_id: "fixture:BUY", symbol: "XAUUSD.ecn", direction: "BUY",
      trigger_time: 1797058800, theoretical_entry: 4200.1, sl: 4195.1, tp: 4220.1, risk: 5, volume: 0.01 } };
}
function order() {
  return { event: "ORDER_RESULT", symbol: "XAUUSD.ecn", ts_utc: "2026-12-12T07:00:01.000Z",
    signal_id: "fixture:BUY", success: true, demo_only: true, tracked_order: 123456,
    result: { ok: true, order: 123456, deal: 0 } };
}
async function fixture(events = [candidate(), order()]) {
  let offset = 0;
  const rows = [];
  for (const event of events) {
    const bytes = encoder.encode(JSON.stringify(event) + "\n");
    rows.push({ id: rows.length + 1, byte_start: offset, byte_end: offset + bytes.length,
      raw_record_bytes: bytes, raw_record_sha256: await digest(bytes), event_type: event.event,
      disposition: "QUARANTINED", batch_id: identity.batchId });
    offset += bytes.length;
  }
  const receipt = { batch_id: identity.batchId, server_namespace: identity.serverNamespace,
    account_fingerprint: identity.accountFingerprint, source_identity: identity.sourceIdentity,
    framing_mode: "JSONL", byte_start: 0, byte_end: offset,
    source_received: rows.length, source_accepted: 0, source_quarantined: rows.length, conflicts: 0 };
  const db = { prepare(sql) { return { bind(...args) { this.args = args; return this; },
    async first() { return sql.includes("runner_ingest_batch_receipts") ? receipt : null; },
    async all() { return { results: rows }; } }; } };
  return { db, rows, receipt };
}

test("projects candidate + successful Demo order only from a committed, byte-verified batch", async () => {
  const { db, rows } = await fixture();
  const result = await projectV31SignalCandidatesFromCommittedBatch(db, identity);
  assert.equal(result.mode, "READ_ONLY_PROJECTION_NO_PUBLICATION");
  assert.equal(result.signals.length, 1);
  assert.equal(result.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(result.signals[0].entryStatus, "ENTRY_PENDING");
  assert.equal(result.signals[0].signal.entry, 4200.1);
  assert.equal(result.signals[0].source.brokerOrderTicket, 123456);
  assert.deepEqual(result.signals[0].sourceEvidence.map((item) => item.sourceRecordId), [1, 2]);
  assert.equal(result.publicationAuthorized, false);
  assert.equal(result.publishNotification, false);
  assert.equal(rows.every((row) => row.disposition === "QUARANTINED"), true);
});

test("candidate without successful order result remains awaiting and non-publishable", async () => {
  const { db } = await fixture([candidate()]);
  const result = await projectV31SignalCandidatesFromCommittedBatch(db, identity);
  assert.equal(result.signals[0].status, "AWAITING_ORDER_RESULT");
  assert.equal(result.signals[0].publicationAuthorized, false);
});

test("rejects a missing or identity-mismatched committed receipt", async () => {
  const { db } = await fixture();
  const broken = { ...db, prepare(sql) { const statement = db.prepare(sql); statement.first = async () => ({ ... (await db.prepare(sql).first()), source_identity: "other" }); return statement; } };
  await assert.rejects(() => projectV31SignalCandidatesFromCommittedBatch(broken, identity),
    /committed_batch_receipt_missing_or_mismatched/);
});

test("rejects mutated raw source bytes even when parsed event fields look valid", async () => {
  const { db, rows } = await fixture();
  rows[0].raw_record_bytes[4] ^= 1;
  await assert.rejects(() => projectV31SignalCandidatesFromCommittedBatch(db, identity),
    /committed_source_record_digest_mismatch/);
});

test("rejects missing source records rather than projecting a partial batch", async () => {
  const { db } = await fixture();
  const incomplete = { prepare(sql) { const statement = db.prepare(sql); statement.all = async () => ({ results: [] }); return statement; } };
  await assert.rejects(() => projectV31SignalCandidatesFromCommittedBatch(incomplete, identity),
    /committed_source_record_count_mismatch/);
});
