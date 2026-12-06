import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const migrationPath = resolve(here, "../../db/migrations/0004_signal_publication_outbox.sql");
const migrationSql = await readFile(migrationPath, "utf8");
const attemptMigrationPath = resolve(here, "../../db/migrations/0005_signal_publication_attempt_ledger.sql");
const attemptMigrationSql = await readFile(attemptMigrationPath, "utf8");

function makeD1({ includeTriggerChangesInMeta = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(migrationSql);
  sqlite.exec(attemptMigrationSql);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() {
          const result = sqlite.prepare(sql).run(...values);
          return { meta: { changes: Number(result.changes) + (includeTriggerChangesInMeta ? 2 : 0) } };
        },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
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
  return db;
}

const signal = (sourceEventId = "SYNTH-XAU-EVENT-000001", payload = null) => ({
  sourceSystem: "SP2L_V31_SYNTHETIC",
  sourceVersion: "SYNTHETIC_VERSION_1",
  sourceEventId,
  payload: payload ?? {
    symbol: "XAUUSD",
    direction: "BUY",
    entry: 4324.5,
    sl: 4320.5,
    tp: 4340.5,
  },
});

const destinations = ["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"];

function setup(options = {}) {
  const { includeTriggerChangesInMeta = false, ...repositoryOptions } = options;
  const db = makeD1({ includeTriggerChangesInMeta });
  let tick = Date.parse("2026-12-05T10:00:00.000Z");
  let id = 0;
  const repository = new D1SignalOutboxRepository(db, {
    now: () => new Date(tick).toISOString(),
    newId: () => `synthetic-id-${++id}`,
    leaseMs: 2_000,
    retryDelayMs: 3_000,
    maxAttempts: 3,
    ...repositoryOptions,
  });
  return { db, repository, advance(ms) { tick += ms; } };
}

test("reserves one signal and four independent destination records atomically", async () => {
  const { db, repository } = setup();
  try {
    const result = await repository.reserveSignal(signal(), destinations);
    assert.ok(result.signalId);
    assert.equal(result.deliveries.length, 4);
    assert.deepEqual(result.deliveries.map((row) => row.destination_key), destinations);
    assert.ok(result.deliveries.every((row) => row.status === "RESERVED"));
  } finally { db.close(); }
});

test("repeated reservation returns the same signal and delivery keys without resetting state", async () => {
  const { db, repository } = setup();
  try {
    const first = await repository.reserveSignal(signal(), destinations);
    const key = first.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    assert.ok(lease);
    const second = await repository.reserveSignal(signal(), destinations);
    assert.equal(second.signalId, first.signalId);
    assert.equal(second.deliveries[0].idempotency_key, key);
    assert.equal(second.deliveries[0].status, "SENDING");
  } finally { db.close(); }
});

test("rejects a changed payload for an already-known immutable source event", async () => {
  const { db, repository } = setup();
  try {
    await repository.reserveSignal(signal(), destinations);
    await assert.rejects(
      () => repository.reserveSignal(signal("SYNTH-XAU-EVENT-000001", {
        symbol: "XAUUSD", direction: "SELL", entry: 4324.5, sl: 4328.5, tp: 4308.5,
      }), destinations),
      /signal_payload_immutable_conflict/,
    );
  } finally { db.close(); }
});

test("uses RETURNING row evidence when D1 total_changes includes trigger writes", async () => {
  const ctx = setup({ includeTriggerChangesInMeta: true });
  const { db, repository } = ctx;
  try {
    const reserved = await repository.reserveSignal(signal("D1-TOTAL-CHANGES-TRIGGERS"), [
      "VIP_FA", "VIP_EN", "PUBLIC_FA",
    ]);
    const keys = Object.fromEntries(reserved.deliveries.map((row) => [row.destination_key, row.idempotency_key]));

    const retryFirst = await repository.claimDelivery(keys.VIP_FA);
    assert.ok(retryFirst);
    await repository.markFailed(keys.VIP_FA, retryFirst.leaseToken, "telegram_rate_limited");
    ctx.advance(3_001);
    const retrySecond = await repository.claimDelivery(keys.VIP_FA);
    assert.ok(retrySecond);
    await repository.markSent(keys.VIP_FA, retrySecond.leaseToken, "456789", "-1001234567890", 200, "a".repeat(64));

    const unknownLease = await repository.claimDelivery(keys.PUBLIC_FA);
    assert.ok(unknownLease);
    await repository.markUnknown(keys.PUBLIC_FA, unknownLease.leaseToken, "transport_ambiguous");
    assert.equal(await repository.quarantineUnknown(keys.PUBLIC_FA, "manual_review"), true);

    const expiryLease = await repository.claimDelivery(keys.VIP_EN);
    assert.ok(expiryLease);
    ctx.advance(2_001);
    assert.equal(await repository.expireSendingLeasesToUnknown(), 1);
    assert.equal(await repository.reconcileLateSuccess({
      idempotencyKey: keys.VIP_EN,
      attemptId: expiryLease.attemptId,
      invocationId: expiryLease.invocationId,
      telegramChatId: "-1001234567890",
      telegramMessageId: "987654",
      httpStatus: 200,
      responseSha256: "b".repeat(64),
    }), true);

    const attempts = await db.prepare(
      "SELECT COUNT(*) AS count FROM signal_publication_attempts WHERE delivery_id IN (SELECT id FROM signal_publication_deliveries WHERE idempotency_key IN (?,?,?))",
    ).bind(keys.VIP_FA, keys.PUBLIC_FA, keys.VIP_EN).first();
    assert.equal(attempts.count, 4);
  } finally { db.close(); }
});

test("allows only one active claim and requires the matching lease token to complete", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const first = await repository.claimDelivery(key);
    assert.ok(first);
    assert.equal(await repository.claimDelivery(key), null);
    await assert.rejects(() => repository.markSent(key, "wrong-lease", 123, "-1001234567890", 200, "d".repeat(64)), /lease_lost/);
    await repository.markSent(key, first.leaseToken, 123, "-1001234567890", 200, "d".repeat(64));
    assert.equal(await repository.claimDelivery(key), null);
  } finally { db.close(); }
});

test("definite failures can retry after delay with the same idempotency key", async () => {
  const ctx = setup();
  const { db, repository } = ctx;
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_EN"]);
    const key = reserved.deliveries[0].idempotency_key;
    const first = await repository.claimDelivery(key);
    await repository.markFailed(key, first.leaseToken, "telegram_rate_limited");
    assert.equal(await repository.claimDelivery(key), null);
    ctx.advance(3_001);
    const retry = await repository.claimDelivery(key);
    assert.ok(retry);
    const row = await db.prepare(
      "SELECT attempts,status FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.attempts, 2);
    assert.equal(row.status, "SENDING");
  } finally { db.close(); }
});

test("retryable failures become terminal at the configured attempt limit", async () => {
  const { db, repository } = setup({ maxAttempts: 1 });
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_EN"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markFailed(key, lease.leaseToken, "telegram_rate_limited");
    const row = await db.prepare(
      "SELECT status,attempts,next_retry_at FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "FAILED_TERMINAL");
    assert.equal(row.attempts, 1);
    assert.equal(row.next_retry_at, null);
    assert.equal(await repository.claimDelivery(key), null);
  } finally { db.close(); }
});

test("ambiguous send outcomes and expired sending leases become UNKNOWN and cannot auto-retry", async () => {
  const ctx = setup();
  const { db, repository } = ctx;
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markUnknown(key, lease.leaseToken, "telegram_timeout");
    assert.equal(await repository.claimDelivery(key), null);
    assert.equal(await repository.quarantineUnknown(key, "manual_reconciliation_required"), true);
    assert.equal(await repository.claimDelivery(key), null);

    const other = await repository.reserveSignal(signal("SYNTH-XAU-EVENT-000002"), ["VIP_FA"]);
    const otherKey = other.deliveries[0].idempotency_key;
    await repository.claimDelivery(otherKey);
    ctx.advance(2_001);
    assert.equal(await repository.expireSendingLeasesToUnknown(), 1);
    assert.equal(await repository.claimDelivery(otherKey), null);
    const row = await db.prepare(
      "SELECT status,last_error_code FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(otherKey).first();
    assert.equal(row.status, "UNKNOWN");
    assert.equal(row.last_error_code, "lease_expired_ambiguous");
  } finally { db.close(); }
});

test("terminal failures, invalid destinations, and invalid identifiers fail closed", async () => {
  const { db, repository } = setup();
  try {
    await assert.rejects(() => repository.reserveSignal(signal(), ["VIP_FA", "VIP_FA"]), /invalid_destination/);
    await assert.rejects(() => repository.reserveSignal(signal(), ["UNKNOWN"]), /invalid_destination/);
    await assert.rejects(() => repository.reserveSignal({
      ...signal(), sourceEventId: " ",
    }, ["VIP_FA"]), /invalid_source_event_id/);

    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markFailed(key, lease.leaseToken, "telegram_chat_forbidden");
    assert.equal(await repository.claimDelivery(key), null);
  } finally { db.close(); }
});

test("unclassified and ambiguous failures cannot be made retryable by a caller", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_EN"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    // Even if a legacy caller supplies an extra truthy argument, it is ignored.
    await repository.markFailed(key, lease.leaseToken, "telegram_timeout", true);
    const row = await db.prepare(
      "SELECT status,attempts,next_retry_at FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "FAILED_TERMINAL");
    assert.equal(row.attempts, 1);
    assert.equal(row.next_retry_at, null);
    assert.equal(await repository.claimDelivery(key), null);
  } finally { db.close(); }
});


test("claim atomically creates one immutable attempt and claim audit row", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    assert.ok(lease?.attemptId);
    assert.ok(lease?.invocationId);
    const attempt = await db.prepare(
      "SELECT id,delivery_id,attempt_number,outcome,invocation_id FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(attempt.attempt_number, 1);
    assert.equal(attempt.outcome, "IN_FLIGHT");
    assert.equal(attempt.invocation_id, lease.invocationId);
    const audit = await db.prepare(
      "SELECT event_type,actor_id FROM signal_publication_attempt_audit WHERE attempt_id=?",
    ).bind(lease.attemptId).first();
    assert.equal(audit.event_type, "CLAIMED");
    assert.equal(audit.actor_id, lease.invocationId);
  } finally { db.close(); }
});

test("attempt insert failure rolls back the guarded delivery claim", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    db.prepare(`CREATE TRIGGER reject_attempt BEFORE INSERT ON signal_publication_attempts
      BEGIN SELECT RAISE(ABORT,'synthetic_attempt_insert_failure'); END`).run();
    await assert.rejects(() => repository.claimDelivery(key), /synthetic_attempt_insert_failure/);
    const row = await db.prepare(
      "SELECT status,attempts,lease_token FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "RESERVED");
    assert.equal(row.attempts, 0);
    assert.equal(row.lease_token, null);
  } finally { db.close(); }
});

test("lease expiry marks the exact attempt UNKNOWN and late success reconciles atomically", async () => {
  const ctx = setup();
  const { db, repository } = ctx;
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    ctx.advance(2_001);
    assert.equal(await repository.expireSendingLeasesToUnknown(), 1);
    const unknown = await db.prepare(
      "SELECT outcome FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(unknown.outcome, "UNKNOWN");
    const evidence = { idempotencyKey:key, attemptId:lease.attemptId,
      invocationId:lease.invocationId, telegramChatId:"-1001234567890",
      telegramMessageId:"987654", httpStatus:200, responseSha256:"a".repeat(64) };
    assert.equal(await repository.reconcileLateSuccess(evidence), true);
    const delivery = await db.prepare(
      "SELECT status,telegram_chat_id,telegram_message_id,response_sha256 FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(delivery.status, "SENT");
    assert.equal(delivery.telegram_chat_id, "-1001234567890");
    assert.equal(delivery.telegram_message_id, "987654");
    const accepted = await db.prepare(
      "SELECT outcome,telegram_chat_id,telegram_message_id,response_sha256 FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(accepted.outcome, "ACCEPTED");
    assert.equal(accepted.telegram_message_id, "987654");
    const audit = await db.prepare(
      "SELECT event_type,evidence_sha256 FROM signal_publication_attempt_audit WHERE attempt_id=? AND event_type='LATE_SUCCESS_RECONCILED'",
    ).bind(lease.attemptId).first();
    assert.equal(audit.evidence_sha256, "a".repeat(64));
  } finally { db.close(); }
});

test("late success rejects wrong invocation and duplicate Telegram identity without partial writes", async () => {
  const { db, repository } = setup();
  try {
    const first = await repository.reserveSignal(signal("SYNTH-LEDGER-1"), ["VIP_FA"]);
    const key1 = first.deliveries[0].idempotency_key;
    const lease1 = await repository.claimDelivery(key1);
    await repository.markUnknown(key1, lease1.leaseToken, "transport_ambiguous");
    const base = { idempotencyKey:key1, attemptId:lease1.attemptId,
      invocationId:lease1.invocationId, telegramChatId:"-1001234567890",
      telegramMessageId:"555", httpStatus:200, responseSha256:"b".repeat(64) };
    assert.equal(await repository.reconcileLateSuccess({...base, invocationId:"wrong"}), false);
    assert.equal(await repository.reconcileLateSuccess(base), true);

    const second = await repository.reserveSignal(signal("SYNTH-LEDGER-2"), ["VIP_FA"]);
    const key2 = second.deliveries[0].idempotency_key;
    const lease2 = await repository.claimDelivery(key2);
    await repository.markUnknown(key2, lease2.leaseToken, "transport_ambiguous");
    const collision = { ...base, idempotencyKey:key2, attemptId:lease2.attemptId,
      invocationId:lease2.invocationId };
    await assert.rejects(() => repository.reconcileLateSuccess(collision));
    const stillUnknown = await db.prepare(
      "SELECT status,telegram_message_id FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key2).first();
    assert.equal(stillUnknown.status, "UNKNOWN");
    assert.equal(stillUnknown.telegram_message_id, null);
  } finally { db.close(); }
});


test("normal accepted send records the composite Telegram message identity", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal("SYNTH-LEDGER-NORMAL"), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markSent(key, lease.leaseToken, "456789", "-1009876543210", 200, "d".repeat(64));
    const attempt = await db.prepare(
      "SELECT outcome,telegram_chat_id,telegram_message_id,response_http_status,response_sha256 FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(attempt.outcome, "ACCEPTED");
    assert.equal(attempt.telegram_chat_id, "-1009876543210");
    assert.equal(attempt.telegram_message_id, "456789");
    assert.equal(attempt.response_http_status, 200);
    assert.equal(attempt.response_sha256, "d".repeat(64));
  } finally { db.close(); }
});

test("late success rejects incomplete or malformed normalized response evidence", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal("SYNTH-LEDGER-EVIDENCE"), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markUnknown(key, lease.leaseToken, "transport_ambiguous");
    const base = { idempotencyKey:key, attemptId:lease.attemptId,
      invocationId:lease.invocationId, telegramChatId:"-1001234567890",
      telegramMessageId:"777", httpStatus:200, responseSha256:"c".repeat(64) };
    await assert.rejects(() => repository.reconcileLateSuccess({...base, responseSha256:"bad"}), /invalid_response_sha256/);
    await assert.rejects(() => repository.reconcileLateSuccess({...base, httpStatus:500}),
      /invalid_accepted_http_status/);
    const row = await db.prepare(
      "SELECT status FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "UNKNOWN");
  } finally { db.close(); }
});
