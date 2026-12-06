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

function makeSharedD1() {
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

const destinations = ["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"];
const signal = {
  sourceSystem: "NEXORA_SYNTHETIC_CONCURRENCY_TEST",
  sourceVersion: "SYNTHETIC_1",
  sourceEventId: "SYNTHETIC-EVENT-RACE-001",
  payload: { symbol: "XAUUSD", direction: "BUY", entry: 4324.5, sl: 4320.5, tp: 4340.5 },
};

function makeWorker(db, workerName, clock) {
  let sequence = 0;
  return new D1SignalOutboxRepository(db, {
    now: () => new Date(clock.value).toISOString(),
    newId: () => `${workerName}-id-${++sequence}`,
    leaseMs: 2_000,
    retryDelayMs: 3_000,
    maxAttempts: 3,
  });
}

async function readDelivery(db, key) {
  return db.prepare(
    "SELECT destination_key,status,attempts,lease_token,telegram_message_id,next_retry_at FROM signal_publication_deliveries WHERE idempotency_key=?",
  ).bind(key).first();
}

test("two workers racing to reserve the same immutable event converge on one event and four rows", async () => {
  const db = makeSharedD1();
  const clock = { value: Date.parse("2026-12-05T10:00:00.000Z") };
  const workerA = makeWorker(db, "worker-a", clock);
  const workerB = makeWorker(db, "worker-b", clock);
  try {
    const [a, b] = await Promise.all([
      workerA.reserveSignal(signal, destinations),
      workerB.reserveSignal(signal, destinations),
    ]);
    assert.equal(a.signalId, b.signalId);
    assert.deepEqual(
      a.deliveries.map((row) => row.idempotency_key).sort(),
      b.deliveries.map((row) => row.idempotency_key).sort(),
    );
    const counts = db.prepare(
      "SELECT (SELECT COUNT(*) FROM signal_publication_events) AS events, (SELECT COUNT(*) FROM signal_publication_deliveries) AS deliveries",
    ).first();
    assert.equal(counts.events, 1);
    assert.equal(counts.deliveries, 4);
  } finally {
    db.close();
  }
});

test("two workers racing to claim one destination produce exactly one lease winner", async () => {
  const db = makeSharedD1();
  const clock = { value: Date.parse("2026-12-05T10:00:00.000Z") };
  const workerA = makeWorker(db, "worker-a", clock);
  const workerB = makeWorker(db, "worker-b", clock);
  try {
    const reserved = await workerA.reserveSignal(signal, ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const claims = await Promise.all([
      workerA.claimDelivery(key),
      workerB.claimDelivery(key),
    ]);
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(claims.filter((claim) => claim === null).length, 1);
    const row = await readDelivery(db, key);
    assert.equal(row.status, "SENDING");
    assert.ok(claims.some((claim) => claim?.leaseToken === row.lease_token));
    const attempts = await db.prepare(
      "SELECT COUNT(*) AS count FROM signal_publication_attempts WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(attempts.count, 1);
  } finally {
    db.close();
  }
});

test("late success after lease expiry cannot overwrite UNKNOWN through the ordinary send path", async () => {
  const db = makeSharedD1();
  const clock = { value: Date.parse("2026-12-05T10:00:00.000Z") };
  const worker = makeWorker(db, "worker-a", clock);
  try {
    const reserved = await worker.reserveSignal(signal, ["VIP_EN"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await worker.claimDelivery(key);
    assert.ok(lease);

    clock.value += 2_001;
    assert.equal(await worker.expireSendingLeasesToUnknown(), 1);
    await assert.rejects(
      () => worker.markSent(key, lease.leaseToken, 987654, "-1001234567890", 200, "e".repeat(64)),
      /signal_delivery_lease_lost/,
    );

    const row = await readDelivery(db, key);
    assert.equal(row.status, "UNKNOWN");
    assert.equal(row.telegram_message_id, null);
    assert.equal(await worker.claimDelivery(key), null);
  } finally {
    db.close();
  }
});

test("success, retryable failure, ambiguity, and untouched reservation remain independent per destination", async () => {
  const db = makeSharedD1();
  const clock = { value: Date.parse("2026-12-05T10:00:00.000Z") };
  const worker = makeWorker(db, "worker-a", clock);
  try {
    const reserved = await worker.reserveSignal(signal, destinations);
    const keys = Object.fromEntries(
      reserved.deliveries.map((row) => [row.destination_key, row.idempotency_key]),
    );

    const publicFaLease = await worker.claimDelivery(keys.PUBLIC_FA);
    await worker.markSent(keys.PUBLIC_FA, publicFaLease.leaseToken, 101, "-1001234567890", 200, "f".repeat(64));

    const vipFaLease = await worker.claimDelivery(keys.VIP_FA);
    await worker.markFailed(keys.VIP_FA, vipFaLease.leaseToken, "telegram_rate_limited", true);

    const publicEnLease = await worker.claimDelivery(keys.PUBLIC_EN);
    await worker.markUnknown(keys.PUBLIC_EN, publicEnLease.leaseToken, "telegram_timeout");

    const rows = {};
    for (const destination of destinations) {
      rows[destination] = await readDelivery(db, keys[destination]);
    }

    assert.equal(rows.PUBLIC_FA.status, "SENT");
    assert.equal(rows.PUBLIC_FA.telegram_message_id, "101");
    assert.equal(rows.VIP_FA.status, "FAILED_RETRYABLE");
    assert.ok(rows.VIP_FA.next_retry_at);
    assert.equal(rows.PUBLIC_EN.status, "UNKNOWN");
    assert.equal(rows.PUBLIC_EN.next_retry_at, null);
    assert.equal(rows.VIP_EN.status, "RESERVED");
    assert.equal(rows.VIP_EN.attempts, 0);
  } finally {
    db.close();
  }
});
