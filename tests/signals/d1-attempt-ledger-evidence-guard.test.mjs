import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const migrationFiles = [
  "0004_signal_publication_outbox.sql",
  "0005_signal_publication_attempt_ledger.sql",
  "0006_attempt_ledger_evidence_transition_guard.sql",
];
const migrationSql = await Promise.all(migrationFiles.map((name) =>
  readFile(resolve(here, "../../db/migrations", name), "utf8")
));

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON");
  for (const sql of migrationSql) sqlite.exec(sql);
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

function setup() {
  const db = makeDb();
  let tick = Date.parse("2026-12-06T08:00:00.000Z");
  let id = 0;
  const repository = new D1SignalOutboxRepository(db, {
    now: () => new Date(tick).toISOString(),
    newId: () => `ledger-audit-${++id}`,
    leaseMs: 2_000,
    retryDelayMs: 3_000,
    maxAttempts: 3,
  });
  const signal = (sourceEventId) => ({
    sourceSystem: "NEXORA_ATTEMPT_LEDGER_AUDIT",
    sourceVersion: "SYNTHETIC_1",
    sourceEventId,
    payload: { symbol: "XAUUSD", direction: "BUY", entry: 4324.5, sl: 4320.5, tp: 4340.5 },
  });
  return { db, repository, signal, advance(ms) { tick += ms; } };
}

test("accepted attempt response evidence cannot be rewritten after acceptance", async () => {
  const { db, repository, signal } = setup();
  try {
    const reserved = await repository.reserveSignal(signal("EVIDENCE-IMMUTABLE-1"), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markSent(key, lease.leaseToken, "456789", "-1001234567890", 200, "a".repeat(64));

    assert.throws(() => db.prepare(
      "UPDATE signal_publication_attempts SET response_sha256=? WHERE id=?",
    ).bind("b".repeat(64), lease.attemptId).run(), /attempt_evidence_requires_outcome_transition/);

    const row = await db.prepare(
      "SELECT outcome,response_sha256 FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(row.outcome, "ACCEPTED");
    assert.equal(row.response_sha256, "a".repeat(64));
  } finally { db.close(); }
});

test("an attempt cannot be marked ACCEPTED without normalized Telegram response evidence", async () => {
  const { db, repository, signal } = setup();
  try {
    const reserved = await repository.reserveSignal(signal("EVIDENCE-INCOMPLETE-1"), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);

    assert.throws(() => db.prepare(
      "UPDATE signal_publication_attempts SET outcome='ACCEPTED' WHERE id=?",
    ).bind(lease.attemptId).run(), /accepted_attempt_requires_normalized_evidence|terminal_attempt_requires_completed_at/);

    const row = await db.prepare(
      "SELECT outcome FROM signal_publication_attempts WHERE id=?",
    ).bind(lease.attemptId).first();
    assert.equal(row.outcome, "IN_FLIGHT");
  } finally { db.close(); }
});

test("retry creates a second immutable attempt and preserves each attempt's outcome audit", async () => {
  const ctx = setup();
  const { db, repository, signal } = ctx;
  try {
    const reserved = await repository.reserveSignal(signal("RETRY-ATTEMPT-HISTORY-1"), ["VIP_EN"]);
    const key = reserved.deliveries[0].idempotency_key;

    const first = await repository.claimDelivery(key);
    await repository.markFailed(key, first.leaseToken, "telegram_rate_limited");
    ctx.advance(3_001);

    const second = await repository.claimDelivery(key);
    assert.ok(second);
    assert.notEqual(first.attemptId, second.attemptId);
    await repository.markSent(key, second.leaseToken, "987654", "-1001234567890", 200, "c".repeat(64));

    const attempts = await db.prepare(
      "SELECT attempt_number,outcome FROM signal_publication_attempts WHERE idempotency_key=? ORDER BY attempt_number",
    ).bind(key).all();
    assert.deepEqual(attempts.results.map((row) => ({ attempt_number: row.attempt_number, outcome: row.outcome })), [
      { attempt_number: 1, outcome: "DEFINITELY_REJECTED" },
      { attempt_number: 2, outcome: "ACCEPTED" },
    ]);

    const audit = await db.prepare(
      "SELECT event_type FROM signal_publication_attempt_audit WHERE delivery_id=? ORDER BY created_at,id",
    ).bind((await db.prepare(
      "SELECT id FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first()).id).all();
    assert.deepEqual(audit.results.map((row) => row.event_type), [
      "CLAIMED", "DEFINITELY_REJECTED", "CLAIMED", "SEND_ACCEPTED",
    ]);
  } finally { db.close(); }
});

test("duplicate late-success reconciliation is idempotent and writes one acceptance audit", async () => {
  const { db, repository, signal } = setup();
  try {
    const reserved = await repository.reserveSignal(signal("DUPLICATE-LATE-SUCCESS-1"), ["VIP_FA"]);
    const key = reserved.deliveries[0].idempotency_key;
    const lease = await repository.claimDelivery(key);
    await repository.markUnknown(key, lease.leaseToken, "transport_ambiguous");
    const evidence = {
      idempotencyKey: key,
      attemptId: lease.attemptId,
      invocationId: lease.invocationId,
      telegramChatId: "-1001234567890",
      telegramMessageId: "1234567",
      httpStatus: 200,
      responseSha256: "d".repeat(64),
    };

    const results = await Promise.all([
      repository.reconcileLateSuccess(evidence),
      repository.reconcileLateSuccess(evidence),
    ]);
    assert.deepEqual(results.sort(), [false, true]);

    const audit = await db.prepare(
      "SELECT COUNT(*) AS count FROM signal_publication_attempt_audit WHERE attempt_id=? AND event_type='LATE_SUCCESS_RECONCILED'",
    ).bind(lease.attemptId).first();
    assert.equal(audit.count, 1);
  } finally { db.close(); }
});
