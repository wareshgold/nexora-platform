import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { D1PublicationAuthorizationRepository } from "../../src/signals/d1-publication-authorization-repository.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0005_signal_publication_attempt_ledger.sql",
  "../../db/migrations/0006_attempt_ledger_evidence_transition_guard.sql",
  "../../db/migrations/0010_durable_publication_authorization.sql",
  "../../db/migrations/0011_publication_approval_evidence.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const migration of migrations) sqlite.exec(migration);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() {
          const result = sqlite.prepare(sql).run(...values);
          return { meta: { changes: Number(result.changes) } };
        },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => statement.run());
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
    close() { sqlite.close(); },
  };
  return { sqlite, db };
}

function setup() {
  const { sqlite, db } = makeD1();
  let id = 0;
  let now = "2026-12-09T10:00:00.000Z";
  const outbox = new D1SignalOutboxRepository(db, {
    now: () => now,
    newId: () => "auth-outbox-" + (++id),
  });
  const authorization = new D1PublicationAuthorizationRepository(db, {
    now: () => now,
    newId: () => "authorization-" + (++id),
  });
  return { sqlite, db, outbox, authorization, setNow(value) { now = value; } };
}

async function reserveDelivery(ctx, eventId = "authorization-event-001") {
  const reserved = await ctx.outbox.reserveSignal({
    sourceSystem: "NEXORA_SYNTHETIC_AUTH_TEST",
    sourceVersion: "auth-test-v1",
    sourceEventId: eventId,
    payload: { text: "Synthetic approved report" },
  }, ["PUBLIC_FA"]);
  const delivery = await ctx.db.prepare(
    `SELECT d.id,d.idempotency_key,d.destination_key,e.source_system,e.source_version,
            e.source_event_id,e.payload_sha256
       FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.idempotency_key=?`,
  ).bind(reserved.deliveries[0].idempotency_key).first();
  return {
    ...delivery,
    deliveryId: delivery.id,
    idempotencyKey: delivery.idempotency_key,
    destinationKey: delivery.destination_key,
    sourceSystem: delivery.source_system,
    sourceVersion: delivery.source_version,
    sourceEventId: delivery.source_event_id,
    payloadSha256: delivery.payload_sha256,
  };
}

async function authorize(ctx, delivery, overrides = {}) {
  const approvalEvidenceJson = JSON.stringify({
    schema: "nexora-publication-approval-evidence-v1",
    operatorConfirmed: true,
    confirmationPhrase: "APPROVE EXACT PUBLICATION",
    reason: "Synthetic test approval",
    approvedAtUtc: "2026-12-09T10:00:00.000Z",
    candidate: {
      deliveryId: delivery.id,
      idempotencyKey: delivery.idempotency_key,
      destinationKey: delivery.destination_key,
      sourceSystem: delivery.source_system,
      sourceVersion: delivery.source_version,
      sourceEventId: delivery.source_event_id,
      payloadSha256: delivery.payload_sha256,
    },
  });
  const approvalEvidenceSha256 = createHash("sha256").update(approvalEvidenceJson).digest("hex");
  return ctx.authorization.createAuthorization({
    deliveryId: delivery.id,
    idempotencyKey: delivery.idempotency_key,
    destinationKey: delivery.destination_key,
    sourceSystem: delivery.source_system,
    sourceVersion: delivery.source_version,
    sourceEventId: delivery.source_event_id,
    payloadSha256: delivery.payload_sha256,
    authorizedByPrincipalId: "owner-principal-001",
    approvalEvidenceSha256,
    approvalEvidenceJson,
    expiresAtUtc: "2026-12-09T11:00:00.000Z",
    ...overrides,
  });
}

test("creates an immutable approval record bound to the exact delivery, source, destination and payload digest", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    const created = await authorize(ctx, delivery);
    assert.equal(created.state, "ACTIVE");
    const row = await ctx.db.prepare(
      "SELECT state,delivery_id,idempotency_key,destination_key,payload_sha256,authorized_by_principal_id,approval_evidence_sha256,approval_evidence_json FROM signal_publication_authorizations WHERE id=?",
    ).bind(created.authorizationId).first();
    assert.equal(row.state, "ACTIVE");
    assert.equal(row.delivery_id, delivery.id);
    assert.equal(row.idempotency_key, delivery.idempotency_key);
    assert.equal(row.destination_key, "PUBLIC_FA");
    assert.equal(row.payload_sha256, delivery.payload_sha256);
    assert.equal(row.authorized_by_principal_id, "owner-principal-001");
    assert.equal(row.approval_evidence_sha256, createHash("sha256").update(row.approval_evidence_json).digest("hex"));
    assert.equal(JSON.parse(row.approval_evidence_json).operatorConfirmed, true);
    const audit = await ctx.db.prepare(
      "SELECT event_type,actor_principal_id,evidence_sha256 FROM signal_publication_authorization_audit WHERE authorization_id=?",
    ).bind(created.authorizationId).first();
    assert.equal(audit.event_type, "AUTHORIZED");
    assert.equal(audit.actor_principal_id, "owner-principal-001");
    assert.equal(audit.evidence_sha256, row.approval_evidence_sha256);
  } finally { ctx.sqlite.close(); }
});

test("rejects approval attempts with a changed destination, source, payload digest or delivery state", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    await assert.rejects(() => authorize(ctx, delivery, { destinationKey: "VIP_FA" }));
    await assert.rejects(() => authorize(ctx, delivery, { payloadSha256: "b".repeat(64) }));
    await assert.rejects(() => authorize(ctx, delivery, { sourceEventId: "other-event" }));
    const lease = await ctx.outbox.claimDelivery(delivery.idempotency_key);
    assert.ok(lease);
    await assert.rejects(() => authorize(ctx, delivery), /mismatch_or_not_eligible/);
  } finally { ctx.sqlite.close(); }
});

test("reserves the approval idempotently for the same delivery and exact idempotency key", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    await authorize(ctx, delivery);
    const first = await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001");
    const second = await ctx.authorization.reserveForDelivery(delivery, "owner-principal-002");
    assert.equal(first, true);
    assert.equal(second, true);
    const rows = await ctx.db.prepare(
      "SELECT authorization_id,delivery_id,idempotency_key,reserved_by_principal_id FROM signal_publication_authorization_reservations",
    ).all();
    assert.equal(rows.results.length, 1);
    assert.equal(rows.results[0].reserved_by_principal_id, "owner-principal-001");
    const audit = await ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM signal_publication_authorization_audit WHERE event_type='RESERVED_FOR_DELIVERY'",
    ).first();
    assert.equal(audit.count, 1);
  } finally { ctx.sqlite.close(); }
});

test("competing reservation calls converge to one durable binding", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    await authorize(ctx, delivery);
    const results = await Promise.all([
      ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"),
      ctx.authorization.reserveForDelivery(delivery, "owner-principal-002"),
    ]);
    assert.deepEqual(results, [true, true]);
    const row = await ctx.db.prepare(
      "SELECT COUNT(*) AS count FROM signal_publication_authorization_reservations",
    ).first();
    assert.equal(row.count, 1);
  } finally { ctx.sqlite.close(); }
});

test("an approval cannot be rebound to a different Outbox delivery", async () => {
  const ctx = setup();
  try {
    const first = await reserveDelivery(ctx, "authorization-event-001");
    const second = await reserveDelivery(ctx, "authorization-event-002");
    await authorize(ctx, first);
    assert.equal(await ctx.authorization.reserveForDelivery(second, "owner-principal-001"), false);
    const changed = { ...first, idempotencyKey: second.idempotency_key, deliveryId: second.id };
    assert.equal(await ctx.authorization.reserveForDelivery(changed, "owner-principal-001"), false);
  } finally { ctx.sqlite.close(); }
});

test("an unreserved expired approval cannot be used, but an already reserved binding survives expiry for a definite retry", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    await authorize(ctx, delivery);
    ctx.setNow("2026-12-09T11:01:00.000Z");
    assert.equal(await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"), false);

    const second = await reserveDelivery(ctx, "authorization-event-002");
    ctx.setNow("2026-12-09T10:00:00.000Z");
    await authorize(ctx, second);
    assert.equal(await ctx.authorization.reserveForDelivery(second, "owner-principal-001"), true);
    ctx.setNow("2026-12-09T12:00:00.000Z");
    assert.equal(await ctx.authorization.reserveForDelivery(second, "owner-principal-002"), true);
  } finally { ctx.sqlite.close(); }
});

test("revoked approvals fail closed even if a reservation already exists", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    const created = await authorize(ctx, delivery);
    assert.equal(await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"), true);
    assert.equal(await ctx.authorization.revokeAuthorization({
      authorizationId: created.authorizationId,
      revokedByPrincipalId: "owner-principal-001",
      reason: "operator_cancelled_before_send",
    }), true);
    assert.equal(await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"), false);
    assert.equal(await ctx.authorization.revokeAuthorization({
      authorizationId: created.authorizationId,
      revokedByPrincipalId: "owner-principal-001",
      reason: "duplicate_revoke",
    }), false);
    const row = await ctx.db.prepare(
      "SELECT state,revocation_reason FROM signal_publication_authorizations WHERE id=?",
    ).bind(created.authorizationId).first();
    assert.equal(row.state, "REVOKED");
    assert.equal(row.revocation_reason, "operator_cancelled_before_send");
  } finally { ctx.sqlite.close(); }
});

test("authorization and reservation records are append-only except the one-way revocation transition", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    const created = await authorize(ctx, delivery);
    await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001");
    assert.throws(() => ctx.db.prepare(
      "UPDATE signal_publication_authorizations SET payload_sha256=? WHERE id=?",
    ).bind("b".repeat(64), created.authorizationId).run(), /publication_authorization_immutable/);
    assert.throws(() => ctx.db.prepare(
      "UPDATE signal_publication_authorizations SET approval_evidence_json='{}' WHERE id=?",
    ).bind(created.authorizationId).run(), /publication_authorization_evidence_immutable/);
    assert.throws(() => ctx.db.prepare(
      "UPDATE signal_publication_authorization_reservations SET reserved_by_principal_id='tampered' WHERE delivery_id=?",
    ).bind(delivery.id).run(), /publication_authorization_reservation_immutable/);
    assert.throws(() => ctx.db.prepare(
      "DELETE FROM signal_publication_authorization_audit",
    ).run(), /publication_authorization_audit_append_only/);
  } finally { ctx.sqlite.close(); }
});

test("expired and malformed authorization inputs fail closed", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    await assert.rejects(() => authorize(ctx, delivery, { expiresAtUtc: "2026-12-09T10:00:00.000Z" }));
    await assert.rejects(() => authorize(ctx, delivery, { approvalEvidenceSha256: "not-a-digest" }));
    await assert.rejects(() => ctx.authorization.reserveForDelivery(delivery, " "));
  } finally { ctx.sqlite.close(); }
});


test("Outbox authorized claim requires a reserved ACTIVE approval in the same SQL transition", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    assert.equal(await ctx.outbox.claimAuthorizedDelivery(delivery.idempotency_key), null);
    const created = await authorize(ctx, delivery);
    assert.equal(await ctx.outbox.claimAuthorizedDelivery(delivery.idempotency_key), null);
    assert.equal(await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"), true);
    assert.ok(await ctx.outbox.claimAuthorizedDelivery(delivery.idempotency_key));
    const row = await ctx.db.prepare(
      "SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(delivery.idempotency_key).first();
    assert.equal(row.status, "SENDING");
    assert.equal(row.attempts, 1);
    assert.equal(await ctx.authorization.revokeAuthorization({
      authorizationId: created.authorizationId,
      revokedByPrincipalId: "owner-principal-001",
      reason: "too_late_after_claim",
    }), true);
  } finally { ctx.sqlite.close(); }
});

test("revocation committed before the atomic authorized claim prevents an Outbox attempt", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    const created = await authorize(ctx, delivery);
    assert.equal(await ctx.authorization.reserveForDelivery(delivery, "owner-principal-001"), true);
    assert.equal(await ctx.authorization.revokeAuthorization({
      authorizationId: created.authorizationId,
      revokedByPrincipalId: "owner-principal-001",
      reason: "operator_cancelled",
    }), true);
    assert.equal(await ctx.outbox.claimAuthorizedDelivery(delivery.idempotency_key), null);
    const row = await ctx.db.prepare(
      "SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(delivery.idempotency_key).first();
    assert.equal(row.status, "RESERVED");
    assert.equal(row.attempts, 0);
  } finally { ctx.sqlite.close(); }
});


test("database trigger rejects a direct reservation timestamp after approval expiry", async () => {
  const ctx = setup();
  try {
    const delivery = await reserveDelivery(ctx);
    const created = await authorize(ctx, delivery);
    assert.throws(() => ctx.db.prepare(
      `INSERT INTO signal_publication_authorization_reservations
        (authorization_id,delivery_id,idempotency_key,reserved_by_principal_id,reserved_at_utc)
       SELECT id,delivery_id,idempotency_key,'owner-principal-001','2026-12-09T11:01:00.000Z'
         FROM signal_publication_authorizations WHERE id=?`,
    ).bind(created.authorizationId).run(), /publication_authorization_not_active_or_binding_mismatch/);
  } finally { ctx.sqlite.close(); }
});
