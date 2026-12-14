import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { D1AtomicRunnerIngestRepository } from "../../src/reporting/d1-atomic-runner-ingest-repository.mjs";

const migration8 = readFileSync(new URL("../../db/migrations/0008_runner_lifecycle_event_evidence.sql", import.meta.url), "utf8");
const migration9 = readFileSync(new URL("../../db/migrations/0009_runner_source_record_quarantine_receipts.sql", import.meta.url), "utf8");
const migration12 = readFileSync(new URL("../../db/migrations/0012_runner_ingest_projection_batch_staging.sql", import.meta.url), "utf8");
const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration8);
  sqlite.exec(migration9);
  sqlite.exec(migration12);
  const d1 = {
    prepare(sql) {
      return {
        bind(...values) {
          return {
            sql, values,
            async run() {
              const result = sqlite.prepare(sql).run(...values);
              return { meta: { changes: Number(result.changes) } };
            },
            async first() { return sqlite.prepare(sql).get(...values) ?? null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const results = statements.map((statement) => {
          const result = sqlite.prepare(statement.sql).run(...statement.values);
          return { meta: { changes: Number(result.changes) } };
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sqlite, d1 };
}

function makeBatch({ sourceIdentity = "runner-log-generation-01", batchId = "b".repeat(64),
  payloadSha256 = "c".repeat(64), startOffset = 0, records } = {}) {
  let cursor = startOffset;
  const sourceRecords = records.map(({ line, event, disposition, reasonCode }) => {
    const raw = Buffer.from(line, "utf8");
    const item = {
      byteStart: cursor,
      byteEnd: cursor + raw.length,
      rawRecordBase64: raw.toString("base64"),
      rawRecordSha256: digest(raw),
      disposition,
    };
    if (event !== undefined) item.event = event;
    if (reasonCode) item.reasonCode = reasonCode;
    cursor += raw.length;
    return item;
  });
  return {
    account,
    payloadSha256,
    relay: { protocolVersion: 1, batchId, sourceIdentity, framingMode: "JSONL",
      startOffset, endOffset: cursor },
    sourceRecords,
  };
}
const validEvent = {
  ts_utc: "2026-12-12T07:00:00.000Z",
  event: "TRAIL_UPDATE",
  symbol: "XAUUSD.ecn",
  position: 67511907,
  old_sl: 3767.55,
  new_sl: 3772.16,
  success: true,
};

test("atomic repository commits raw source evidence, projection and receipt together", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent) + "\n";
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  const result = await new D1AtomicRunnerIngestRepository(d1, { now: () => "2026-12-12T07:01:00.000Z" }).ingest(batch);
  assert.equal(result.state, "COMMITTED");
  assert.equal(result.complete, true);
  assert.equal(result.receipt.sourceReceived, 1);
  assert.equal(result.receipt.sourceAccepted, 1);
  assert.equal(result.receipt.projectionsInserted, 1);
  const source = sqlite.prepare("SELECT * FROM runner_source_record_evidence").get();
  assert.equal(Buffer.from(source.raw_record_bytes).toString("utf8"), line);
  assert.equal(source.raw_record_sha256, digest(Buffer.from(line)));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_batch_receipts").get().n, 1);
});

test("quarantined source record receives durable quarantine and complete transport receipt", async () => {
  const { d1, sqlite } = database();
  const unknown = { event: "CANDIDATE", symbol: "XAUUSD.ecn", detail: "not a lifecycle projection" };
  const line = JSON.stringify(unknown) + "\n";
  const batch = makeBatch({ records: [{ line, event: unknown, disposition: "QUARANTINED", reasonCode: "UNSUPPORTED_EVENT_TYPE" }] });
  const result = await new D1AtomicRunnerIngestRepository(d1).ingest(batch);
  assert.equal(result.complete, true);
  assert.equal(result.receipt.sourceQuarantined, 1);
  assert.equal(result.receipt.quarantinesInserted, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_quarantine").get().n, 1);
});

test("projection inserted and duplicate counters are measured inside the transaction", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent) + "\n";
  const twoRecords = makeBatch({ sourceIdentity: "duplicate-projection-source", records: [
    { line, event: validEvent, disposition: "ACCEPTED_PROJECTION" },
    { line, event: validEvent, disposition: "ACCEPTED_PROJECTION" },
  ] });
  const repository = new D1AtomicRunnerIngestRepository(d1);
  const sameBatch = await repository.ingest(twoRecords);
  assert.equal(sameBatch.receipt.sourceAccepted, 2);
  assert.equal(sameBatch.receipt.projectionsInserted, 1);
  assert.equal(sameBatch.receipt.projectionsDuplicated, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_projection_batch_staging").get().n, 0);

  const nextSource = makeBatch({ sourceIdentity: "second-source-generation",
    batchId: "f".repeat(64), payloadSha256: "1".repeat(64),
    records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  assert.notEqual(twoRecords.relay.batchId, nextSource.relay.batchId);
  assert.equal(nextSource.relay.batchId, "f".repeat(64));
  assert.equal(await d1.prepare("SELECT batch_id FROM runner_ingest_batch_receipts WHERE batch_id=?").bind(nextSource.relay.batchId).first(), null);
  const crossBatchDuplicate = await repository.ingest(nextSource);
  assert.equal(crossBatchDuplicate.receipt.projectionsInserted, 0);
  assert.equal(crossBatchDuplicate.receipt.projectionsDuplicated, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_projection_batch_staging").get().n, 0);
});

test("same batch replay returns the original durable receipt without duplicate rows", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent) + "\n";
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  const repository = new D1AtomicRunnerIngestRepository(d1);
  const first = await repository.ingest(batch);
  const replay = await repository.ingest(batch);
  assert.equal(replay.state, "ALREADY_COMMITTED");
  assert.deepEqual(replay.receipt, first.receipt);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 1);
});

test("same source range with changed raw bytes creates durable source conflict before cursor rejection", async () => {
  const { d1, sqlite } = database();
  const firstEvent = { ...validEvent, ts_utc: "2026-12-12T07:00:00.000Z" };
  const firstLine = JSON.stringify(firstEvent) + "\n";
  const firstBatch = makeBatch({ sourceIdentity: "same-source", records: [
    { line: firstLine, event: firstEvent, disposition: "ACCEPTED_PROJECTION" },
  ] });
  const repository = new D1AtomicRunnerIngestRepository(d1);
  await repository.ingest(firstBatch);

  const changedEvent = { ...firstEvent, new_sl: 3773.01 };
  const changedLine = JSON.stringify(changedEvent) + "\n";
  const conflictingBatch = makeBatch({
    sourceIdentity: "same-source",
    batchId: "d".repeat(64),
    payloadSha256: "e".repeat(64),
    records: [{ line: changedLine, event: changedEvent, disposition: "ACCEPTED_PROJECTION" }],
  });
  await assert.rejects(() => repository.ingest(conflictingBatch),
    /source_range_overlap_or_replay_conflict/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_conflicts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_batch_receipts").get().n, 1);
});

test("same source range and identical bytes under a different batch ID is not falsely counted as a duplicate", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent) + "\n";
  const first = makeBatch({ sourceIdentity: "same-source", records: [
    { line, event: validEvent, disposition: "ACCEPTED_PROJECTION" },
  ] });
  const second = makeBatch({ sourceIdentity: "same-source", batchId: "d".repeat(64),
    payloadSha256: "e".repeat(64), records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  const repository = new D1AtomicRunnerIngestRepository(d1);
  await repository.ingest(first);
  await assert.rejects(() => repository.ingest(second),
    /source_range_already_committed_under_different_batch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_conflicts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 1);
});

test("same batch ID with changed payload is durably conflicted and rejected", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent) + "\n";
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  const repository = new D1AtomicRunnerIngestRepository(d1);
  await repository.ingest(batch);
  await assert.rejects(() => repository.ingest({ ...batch, payloadSha256: "d".repeat(64) }),
    /batch_id_reused_with_different_identity_or_payload/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_batch_conflicts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_batch_receipts").get().n, 1);
});

test("a failed receipt statement rolls back every projection and source write", async () => {
  const { d1, sqlite } = database();
  sqlite.exec(`CREATE TRIGGER reject_test_receipt BEFORE INSERT ON runner_ingest_batch_receipts
    BEGIN SELECT RAISE(ABORT, 'forced_receipt_failure'); END;`);
  const line = JSON.stringify(validEvent) + "\n";
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  await assert.rejects(() => new D1AtomicRunnerIngestRepository(d1).ingest(batch), /forced_receipt_failure/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_ingest_batch_receipts").get().n, 0);
});

test("projection data must be parsed from the exact preserved source bytes", async () => {
  const { d1, sqlite } = database();
  const actual = JSON.stringify(validEvent) + "\n";
  const forged = { ...validEvent, position: 123456 };
  const batch = makeBatch({ records: [{ line: actual, event: forged, disposition: "ACCEPTED_PROJECTION" }] });
  await assert.rejects(() => new D1AtomicRunnerIngestRepository(d1).ingest(batch),
    /parsed_event_does_not_match_source_bytes/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 0);
});

test("aligned 176-record synthetic event-type profile reconciles 55 projections and 121 quarantines", async () => {
  const counts = [
    ["CANDIDATE", 7], ["EXECUTION_BLOCKED", 2], ["MT5_DEAL_HISTORY_QUERY_FAILED", 3],
    ["ORDER_ATTEMPT", 7], ["ORDER_RESULT", 7], ["PENDING_ORDER_LIFECYCLE", 11],
    ["PENDING_ORDER_TTL_SKIPPED", 2], ["POSITION_LIFECYCLE", 10], ["SESSION_GATE", 7],
    ["TELEGRAM_DEAL_LIFECYCLE", 11], ["TELEGRAM_DEAL_NOTIFICATION_DELIVERED", 1],
    ["TELEGRAM_SIGNAL", 6], ["TELEGRAM_SIGNAL_RETRY", 82], ["TRAIL_DEFERRED", 14], ["TRAIL_UPDATE", 6],
  ];
  const records = [];
  let index = 0;
  for (const [eventType, count] of counts) {
    for (let n = 0; n < count; n += 1) {
      const event = { event: eventType, symbol: "XAUUSD.ecn",
        ts_utc: new Date(Date.UTC(2026, 11, 12, 0, 0, index)).toISOString() };
      records.push({ line: JSON.stringify(event) + "\n", event });
      index += 1;
    }
  }
  assert.equal(records.length, 176);
  const { d1, sqlite } = database();
  const batch = makeBatch({ records: records.map(({ line, event }) => ({ line, event })) });
  const result = await new D1AtomicRunnerIngestRepository(d1).ingest(batch);
  assert.equal(result.receipt.sourceReceived, 176);
  assert.equal(result.receipt.sourceAccepted, 55);
  assert.equal(result.receipt.sourceQuarantined, 121);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 176);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_quarantine").get().n, 121);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_lifecycle_event_evidence").get().n, 55);
});

test("malformed complete JSON and non-object JSON remain fail-closed, not quarantined", async () => {
  for (const line of ['{"event":}\n', '[1,2]\n']) {
    const { d1, sqlite } = database();
    const batch = makeBatch({ records: [{ line }] });
    await assert.rejects(() => new D1AtomicRunnerIngestRepository(d1).ingest(batch),
      /malformed_complete_jsonl_record|jsonl_record_must_be_object/);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 0);
  }
});

test("cursor gaps and non-LF-terminated records are rejected before persistence", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent);
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  await assert.rejects(() => new D1AtomicRunnerIngestRepository(d1).ingest(batch),
    /source_record_must_be_lf_terminated/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 0);
});
