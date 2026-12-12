import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { D1AtomicRunnerIngestRepository } from "../../src/reporting/d1-atomic-runner-ingest-repository.mjs";

const migration8 = readFileSync(new URL("../../db/migrations/0008_runner_lifecycle_event_evidence.sql", import.meta.url), "utf8");
const migration9 = readFileSync(new URL("../../db/migrations/0009_runner_source_record_quarantine_receipts.sql", import.meta.url), "utf8");
const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
};
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration8);
  sqlite.exec(migration9);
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

test("cursor gaps and non-LF-terminated records are rejected before persistence", async () => {
  const { d1, sqlite } = database();
  const line = JSON.stringify(validEvent);
  const batch = makeBatch({ records: [{ line, event: validEvent, disposition: "ACCEPTED_PROJECTION" }] });
  await assert.rejects(() => new D1AtomicRunnerIngestRepository(d1).ingest(batch),
    /source_record_must_be_lf_terminated/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM runner_source_record_evidence").get().n, 0);
});
