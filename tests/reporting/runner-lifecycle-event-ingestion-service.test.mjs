import test from "node:test";
import assert from "node:assert/strict";
import { ingestRunnerLifecycleEventExport } from "../../src/reporting/runner-lifecycle-event-ingestion-service.mjs";

const event = { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 123, canonical: false };
const account = { serverNamespace: "OtetGroup-MT5", accountFingerprint: "sha256:" + "a".repeat(64) };

test("source extraction quarantine forces a partial batch even when accepted events are valid", async () => {
  let received;
  const repository = { async ingestBatch(batch) {
    received = batch;
    return {
      accepted: true, complete: batch.status === "OK",
      inserted: batch.events.length, duplicates: 0, conflicts: 0,
      quarantined: batch.quarantined.length,
    };
  } };
  const result = await ingestRunnerLifecycleEventExport(repository, {
    account, events: [event],
    sourceQuarantined: [{ reason: "MALFORMED_OR_TRUNCATED_EVENT_JSON", sourceOffset: 500 }],
  });
  assert.equal(received.status, "PARTIAL");
  assert.equal(received.complete, false);
  assert.equal(received.quarantined.length, 1);
  assert.equal(result.sourceStatus, "PARTIAL");
  assert.equal(result.sourceComplete, false);
  assert.equal(result.sourceAccepted, 1);
  assert.equal(result.sourceQuarantined, 1);
  assert.equal(result.persistence.complete, false);
});

test("adapter quarantine and source extraction quarantine are both retained", async () => {
  let received;
  const repository = { async ingestBatch(batch) {
    received = batch;
    return { accepted: true, complete: false, inserted: batch.events.length,
      duplicates: 0, conflicts: 0, quarantined: batch.quarantined.length };
  } };
  const result = await ingestRunnerLifecycleEventExport(repository, {
    account,
    events: [event, { event: "UNKNOWN_EVENT", symbol: "XAUUSD.ecn" }],
    sourceQuarantined: [{ reason: "TRUNCATED_SOURCE_RECORD" }],
  });
  assert.equal(result.sourceAccepted, 1);
  assert.equal(result.sourceQuarantined, 2);
  assert.deepEqual(received.quarantined.map((item) => item.reason),
    ["UNSUPPORTED_EVENT_TYPE", "TRUNCATED_SOURCE_RECORD"]);
});

test("invalid source quarantine metadata is rejected before persistence", async () => {
  let called = false;
  const repository = { async ingestBatch() { called = true; } };
  await assert.rejects(() => ingestRunnerLifecycleEventExport(repository, {
    account, events: [event], sourceQuarantined: "not-an-array",
  }), /invalid_source_quarantine_evidence/);
  assert.equal(called, false);
});


test("all-rejected event batch remains QUARANTINED and is not accepted", async () => {
  let received;
  const repository = { async ingestBatch(batch) {
    received = batch;
    return { accepted: batch.status !== "QUARANTINED", complete: false,
      inserted: 0, duplicates: 0, conflicts: 0, quarantined: batch.quarantined.length };
  } };
  const result = await ingestRunnerLifecycleEventExport(repository, {
    account, events: [{ event: "UNSUPPORTED_EVENT", symbol: "XAUUSD.ecn" }],
  });
  assert.equal(received.status, "QUARANTINED");
  assert.equal(result.sourceStatus, "QUARANTINED");
  assert.equal(result.persistence.accepted, false);
});
