import test from "node:test";
import assert from "node:assert/strict";
import { D1SecurityRepository } from "../../src/repositories/d1-security-repository.mjs";

function fakeD1(changes = 1, row = { session_id_hash: "a".repeat(64), principal_id: "principal-1", csrf_token_hash: "b".repeat(64), auth_level: "standard", expires_at: "2027-01-01T00:00:00.000Z" }) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async run() {
              calls.push({ sql, values, operation: "run" });
              return { meta: { changes } };
            },
            async first() {
              calls.push({ sql, values, operation: "first" });
              return row;
            },
          };
        },
      };
    },
  };
}

test("webhook claim is an atomic conditional upsert and returns a lease token", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, {
    now: () => "2026-12-03T08:00:00.000Z",
    newToken: () => "lease-1",
  });
  assert.equal(await repo.claimUpdate(123), "lease-1");
  assert.match(db.calls[0].sql, /ON CONFLICT\(update_id\) DO UPDATE/);
  assert.match(db.calls[0].sql, /lease_expires_at <= excluded\.updated_at/);
  assert.deepEqual(db.calls[0].values, [123, "lease-1", "2026-12-03T08:02:00.000Z", "2026-12-03T08:00:00.000Z", "2026-12-03T08:00:00.000Z"]);
});

test("webhook claim returns null when another worker owns or processed update", async () => {
  const repo = new D1SecurityRepository(fakeD1(0), { newToken: () => "lease-2" });
  assert.equal(await repo.claimUpdate(123), null);
});

test("terminal webhook state update is fenced by lease token", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-03T08:00:00.000Z" });
  await repo.markProcessed(123, "lease-1");
  assert.match(db.calls[0].sql, /lease_token=\?/);
  assert.deepEqual(db.calls[0].values.slice(-2), [123, "lease-1"]);
});

test("stale webhook lease cannot mark update processed", async () => {
  const repo = new D1SecurityRepository(fakeD1(0));
  await assert.rejects(() => repo.markProcessed(123, "stale-token"), /webhook_lease_lost/);
});

test("delivery claim is unique per notice and recipient and lease-fenced", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { newToken: () => "delivery-lease" });
  assert.equal(await repo.claimDelivery("notice-1", "principal-1", "tg-123"), "delivery-lease");
  assert.match(db.calls[0].sql, /ON CONFLICT\(notice_id,recipient_principal_id\) DO UPDATE/);
  assert.equal(db.calls[0].values[1], "notice-1");
});

test("delivery claim returns null for an already-sent recipient", async () => {
  const repo = new D1SecurityRepository(fakeD1(0));
  assert.equal(await repo.claimDelivery("notice-1", "principal-1", "tg-123"), null);
});

test("delivery success requires the current lease token", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db);
  await repo.markDeliverySent("notice-1", "principal-1", "lease-1", { messageId: 55 });
  assert.match(db.calls[0].sql, /status='processing' AND lease_token=\?/);
  assert.equal(db.calls[0].values[0], "55");
});

test("stale delivery lease is rejected", async () => {
  const repo = new D1SecurityRepository(fakeD1(0));
  await assert.rejects(() => repo.markDeliveryFailed("n", "p", "stale", "failed"), /delivery_lease_lost/);
});

test("lease duration is validated", () => {
  assert.throws(() => new D1SecurityRepository(fakeD1(), { leaseMs: 1 }), /at least 1000/);
});


test("stores only hashed session identifiers and CSRF verifier", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-03T08:00:00.000Z" });
  await repo.createSession({
    sessionIdHash: "a".repeat(64),
    csrfTokenHash: "b".repeat(64),
    principalId: "principal-1",
    expiresAt: "2026-12-03T09:00:00.000Z",
  });
  assert.match(db.calls[0].sql, /INSERT INTO sessions/);
  assert.deepEqual(db.calls[0].values, [
    "a".repeat(64), "principal-1", "b".repeat(64),
    "2026-12-03T08:00:00.000Z", "2026-12-03T08:00:00.000Z",
    "2026-12-03T09:00:00.000Z",
  ]);
});

test("rejects expired or malformed session records", async () => {
  const repo = new D1SecurityRepository(fakeD1(), { now: () => "2026-12-03T08:00:00.000Z" });
  await assert.rejects(() => repo.createSession({
    sessionIdHash: "raw-session-token", csrfTokenHash: "b".repeat(64),
    principalId: "p", expiresAt: "2026-12-03T09:00:00.000Z",
  }), /invalid_session_record/);
  await assert.rejects(() => repo.createSession({
    sessionIdHash: "a".repeat(64), csrfTokenHash: "b".repeat(64),
    principalId: "p", expiresAt: "2026-12-03T07:00:00.000Z",
  }), /invalid_session_expiry/);
});

test("looks up only active, unexpired sessions", async () => {
  const db = fakeD1();
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-03T08:00:00.000Z" });
  const session = await repo.findActiveSession("a".repeat(64));
  assert.equal(session.principal_id, "principal-1");
  assert.match(db.calls[0].sql, /revoked_at IS NULL AND expires_at > \?/);
});

test("revokes a session idempotently", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-03T08:00:00.000Z" });
  assert.equal(await repo.revokeSession("a".repeat(64)), true);
  assert.match(db.calls[0].sql, /revoked_at IS NULL/);
});


test("Runner lifecycle ingestion writes an authorized reporting audit action", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-08T08:00:00.000Z" });
  await repo.writeAuditEvent({
    action: "reporting.runner_lifecycle_event_ingest",
    outcome: "success",
    resourceType: "reporting",
    actorPrincipalId: "owner-1",
    correlationId: "runner-event-correlation-01",
    metadata: { reason: "ingest_complete" },
  });
  assert.match(db.calls[0].sql, /INSERT INTO audit_events/);
  assert.equal(db.calls[0].values[2], "reporting.runner_lifecycle_event_ingest");
  assert.equal(db.calls[0].values[3], "reporting");
  assert.equal(db.calls[0].values[4], "success");
  assert.equal(db.calls[0].values[6], '{"reason":"ingest_complete"}');
});


test("Runner signal query writes an authorized reporting read audit action", async () => {
  const db = fakeD1(1);
  const repo = new D1SecurityRepository(db, { now: () => "2026-12-08T08:00:00.000Z" });
  await repo.writeAuditEvent({
    action: "reporting.runner_lifecycle_event_read",
    outcome: "success",
    resourceType: "reporting",
    actorPrincipalId: "owner-1",
    correlationId: "runner-query-correlation-01",
    metadata: { reason: "signal_events_linked" },
  });
  assert.equal(db.calls[0].values[2], "reporting.runner_lifecycle_event_read");
  assert.equal(db.calls[0].values[4], "success");
  assert.equal(db.calls[0].values[6], '{"reason":"signal_events_linked"}');
});
