import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { runScheduledOldSignalCleanup } from "../../src/signals/old-signal-cleanup.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0014_telegram_message_cleanups.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of migrations) sqlite.exec(migration);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() { const r = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(r.changes) } }; },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
  };
  return { sqlite, db };
}

function insertDelivery(db, { id, signalId, destinationKey, messageId, sentAt }) {
  db.prepare(
    `INSERT OR IGNORE INTO signal_publication_events
       (id, source_system, source_version, source_event_id, payload_json, payload_sha256, created_at)
     VALUES (?, 'SP2L_V31', 'V31-LIVE-1', ?, '{}', ?, ?)`,
  ).bind(signalId, "src-" + signalId, "a".repeat(64), sentAt).run();
  db.prepare(
    `INSERT INTO signal_publication_deliveries
       (id, signal_id, destination_key, idempotency_key, status, attempts,
        telegram_message_id, created_at, updated_at, sent_at)
     VALUES (?, ?, ?, ?, 'SENT', 1, ?, ?, ?, ?)`,
  ).bind(id, signalId, destinationKey, (id + "x".repeat(83)).slice(0, 83),
    String(messageId), sentAt, sentAt, sentAt).run();
}

const ENV = {
  TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value",
  TELEGRAM_PUBLIC_FA_CHAT_ID: "-1001",
  TELEGRAM_PUBLIC_EN_CHAT_ID: "-1002",
  TELEGRAM_VIP_FA_CHAT_ID: "-1003",
  TELEGRAM_VIP_EN_CHAT_ID: "-1004",
};

test("old signal and result messages are deleted once after Tehran midnight", async () => {
  const { sqlite, db } = makeDb();
  try {
    insertDelivery(db, { id: "d1", signalId: "s1", destinationKey: "PUBLIC_FA",
      messageId: 101, sentAt: "2026-12-20T10:00:00.000Z" });
    insertDelivery(db, { id: "d2", signalId: "s1", destinationKey: "VIP_EN",
      messageId: 102, sentAt: "2026-12-20T10:00:00.000Z" });
    insertDelivery(db, { id: "d3", signalId: "s2", destinationKey: "PUBLIC_FA",
      messageId: 103, sentAt: "2026-12-20T21:00:00.000Z" });
    const calls = [];
    const fetchImpl = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ method: String(url).split("/").pop(), body });
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    };
    // 2026-12-20T20:35Z is Tehran 2026-12-21 00:05.
    const result = await runScheduledOldSignalCleanup({ DB: db, ...ENV },
      { now: new Date("2026-12-20T20:35:00Z"), fetchImpl });
    assert.equal(result.status, "DONE");
    assert.equal(result.deleted, 2);
    assert.equal(result.failed, 0);
    assert.deepEqual(calls.map((call) => [call.body.chat_id, call.body.message_id]), [
      ["-1001", 101], ["-1004", 102],
    ]);
    // The message from the new day is not touched.
    assert.ok(calls.every((call) => call.body.message_id !== 103));

    const second = await runScheduledOldSignalCleanup({ DB: db, ...ENV },
      { now: new Date("2026-12-20T20:36:00Z"), fetchImpl });
    assert.equal(second.status, "NOTHING_TO_CLEAN");
    assert.equal(calls.length, 2);

    const rows = sqlite.prepare("SELECT delivery_id, status FROM telegram_message_cleanups ORDER BY delivery_id").all();
    assert.deepEqual(rows.map((row) => [row.delivery_id, row.status]), [["d1", "DELETED"], ["d2", "DELETED"]]);
  } finally { sqlite.close(); }
});

test("cleanup runs only in the first hour after Tehran midnight and records failures once", async () => {
  const { sqlite, db } = makeDb();
  try {
    insertDelivery(db, { id: "d9", signalId: "s9", destinationKey: "VIP_FA",
      messageId: 999, sentAt: "2026-12-18T10:00:00.000Z" });
    assert.equal((await runScheduledOldSignalCleanup({ DB: db, ...ENV },
      { now: new Date("2026-12-20T10:00:00Z") })).status, "NOT_DUE");
    let calls = 0;
    const fetchImpl = async () => {
      calls += 1;
      return new Response(JSON.stringify({ ok: false, description: "Bad Request: message can't be deleted" }), { status: 400 });
    };
    const result = await runScheduledOldSignalCleanup({ DB: db, ...ENV },
      { now: new Date("2026-12-20T20:35:00Z"), fetchImpl });
    assert.equal(result.status, "DONE");
    assert.equal(result.failed, 1);
    assert.match(result.failures[0].error, /can't be deleted/);
    const again = await runScheduledOldSignalCleanup({ DB: db, ...ENV },
      { now: new Date("2026-12-20T20:40:00Z"), fetchImpl });
    assert.equal(again.status, "NOTHING_TO_CLEAN");
    assert.equal(calls, 1);
  } finally { sqlite.close(); }
});
