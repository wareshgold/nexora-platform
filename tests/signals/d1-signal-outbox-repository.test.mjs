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

function makeD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec(migrationSql);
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
  const db = makeD1();
  let tick = Date.parse("2026-12-05T10:00:00.000Z");
  let id = 0;
  const repository = new D1SignalOutboxRepository(db, {
    now: () => new Date(tick).toISOString(),
    newId: () => `synthetic-id-${++id}`,
    leaseMs: 2_000,
    retryDelayMs: 3_000,
    maxAttempts: 3,
    ...options,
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

test("allows only one active claim and requires the matching lease token to complete", async () => {
  const { db, repository } = setup();
  try {
    const reserved = await repository.reserveSignal(signal(), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const first = await repository.claimDelivery(key);
    assert.ok(first);
    assert.equal(await repository.claimDelivery(key), null);
    await assert.rejects(() => repository.markSent(key, "wrong-lease", 123), /lease_lost/);
    await repository.markSent(key, first.leaseToken, 123);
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
