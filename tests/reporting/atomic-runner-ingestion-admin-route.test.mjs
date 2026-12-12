import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createAtomicRunnerIngestAdminRoute } from "../../src/reporting/atomic-runner-ingestion-admin-route.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const context = { permission: "reporting:runner_source:ingest", roles: ["owner"],
  principalId: "synthetic-admin", correlationId: "synthetic-correlation" };
const event = { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 12345 };
const line = JSON.stringify(event) + "\n";
const raw = Buffer.from(line);
const envelope = {
  account: { serverNamespace: "CI", accountFingerprint: "sha256:" + "a".repeat(64) },
  relay: { protocolVersion: 1, batchId: "b".repeat(64), sourceIdentity: "synthetic-source",
    framingMode: "JSONL", startOffset: 0, endOffset: raw.length },
  sourceRecords: [{ byteStart: 0, byteEnd: raw.length, rawRecordBase64: raw.toString("base64"),
    rawRecordSha256: hash(raw), disposition: "ACCEPTED_PROJECTION", event }],
};
const receipt = {
  batchId: envelope.relay.batchId, payloadSha256: "", serverNamespace: "CI",
  accountFingerprint: envelope.account.accountFingerprint, sourceIdentity: "synthetic-source",
  framingMode: "JSONL", startOffset: 0, endOffset: raw.length,
  sourceReceived: 1, sourceAccepted: 1, sourceQuarantined: 0,
  sourceRecordsInserted: 1, sourceRecordsDuplicated: 0,
  projectionsInserted: 1, projectionsDuplicated: 0,
  quarantinesInserted: 0, quarantinesDuplicated: 0, conflicts: 0,
};

function request(bodyBytes, suppliedDigest = hash(bodyBytes)) {
  return new Request("https://example.invalid/admin/api/reporting/runner-source/ingest", {
    method: "POST",
    headers: { "content-type": "application/json", "X-NEXORA-Payload-SHA256": suppliedDigest },
    body: bodyBytes,
  });
}

test("route hashes exact raw request bytes and emits a complete ACK only for matching durable receipt", async () => {
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  const payloadSha256 = hash(bodyBytes);
  let received;
  let auditEvent;
  const route = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest(input) {
      received = input;
      return { state: "COMMITTED", complete: true, receipt: { ...receipt, payloadSha256 } };
    } }),
    securityRepositoryFactory: () => ({ async writeAuditEvent(event) { auditEvent = event; } }),
  });
  const response = await route.handler(request(bodyBytes), { DB: {} }, context);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.complete, true);
  assert.equal(received.payloadSha256, payloadSha256);
  assert.equal(body.receipt.payloadSha256, payloadSha256);
  assert.equal(auditEvent.action, "reporting.runner_lifecycle_event_ingest");
  assert.deepEqual(auditEvent.metadata, { reason: "atomic_source_receipt_committed" });
});

test("digest mismatch is rejected before repository invocation", async () => {
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  let called = false;
  const route = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest() { called = true; throw new Error("must_not_run"); } }),
    securityRepositoryFactory: () => ({ async writeAuditEvent() {} }),
  });
  const response = await route.handler(request(bodyBytes, "f".repeat(64)), { DB: {} }, context);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "payload_digest_mismatch");
  assert.equal(called, false);
});

test("permission failure is closed before body processing", async () => {
  const route = createAtomicRunnerIngestAdminRoute();
  const response = await route.handler(request(Buffer.from("{}")), { DB: {} }, { permission: "wrong", roles: [] });
  assert.equal(response.status, 403);
});

test("request byte limit is enforced on the exact raw body", async () => {
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  const route = createAtomicRunnerIngestAdminRoute({ maxBodyBytes: 16 });
  const response = await route.handler(request(bodyBytes), { DB: {} }, context);
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "request_too_large");
});

test("record count above the hard bound is rejected before repository invocation", async () => {
  const tooMany = {
    ...envelope,
    sourceRecords: Array.from({ length: 501 }, () => envelope.sourceRecords[0]),
  };
  const bodyBytes = Buffer.from(JSON.stringify(tooMany));
  let called = false;
  const route = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest() { called = true; throw new Error("must_not_run"); } }),
  });
  const response = await route.handler(request(bodyBytes), { DB: {} }, context);
  assert.equal(response.status, 422);
  assert.equal((await response.json()).error, "invalid_atomic_runner_envelope");
  assert.equal(called, false);
});

test("source conflicts return 409 while storage failures return 503", async () => {
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  const conflictRoute = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest() { throw new Error("batch_id_reused_with_different_identity_or_payload"); } }),
  });
  const conflictResponse = await conflictRoute.handler(request(bodyBytes), { DB: {} }, context);
  assert.equal(conflictResponse.status, 409);
  assert.equal((await conflictResponse.json()).error, "source_conflict");

  const unavailableRoute = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest() { throw new Error("D1 temporarily unavailable"); } }),
  });
  const unavailableResponse = await unavailableRoute.handler(request(bodyBytes), { DB: {} }, context);
  assert.equal(unavailableResponse.status, 503);
  assert.equal((await unavailableResponse.json()).error, "ingestion_unavailable");
});

test("audit failure withholds ACK even though a receipt may already exist for retry", async () => {
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  const payloadSha256 = hash(bodyBytes);
  const route = createAtomicRunnerIngestAdminRoute({
    repositoryFactory: () => ({ async ingest() {
      return { state: "COMMITTED", complete: true, receipt: { ...receipt, payloadSha256 } };
    } }),
    securityRepositoryFactory: () => ({ async writeAuditEvent() { throw new Error("audit_offline"); } }),
  });
  const response = await route.handler(request(bodyBytes), { DB: {} }, context);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "reporting_audit_unavailable");
});
