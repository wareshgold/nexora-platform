import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import {
  collectReportStats,
  duePerformanceReports,
  postPerformanceReport,
  renderPerformanceReportText,
} from "../../src/signals/performance-report.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0008_runner_lifecycle_event_evidence.sql",
  "../../db/migrations/0013_performance_report_posts.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

const ACCOUNT_FINGERPRINT = "sha256:" + "b".repeat(64);
const SERVER_NAMESPACE = "OtetGroup-MT5";
const CHAT_IDS = {
  TELEGRAM_PUBLIC_FA_CHAT_ID: "-1001",
  TELEGRAM_PUBLIC_EN_CHAT_ID: "-1002",
  TELEGRAM_VIP_FA_CHAT_ID: "-1003",
  TELEGRAM_VIP_EN_CHAT_ID: "-1004",
};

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

let shaCounter = 0;
function insertEvent(db, { signalId, eventType, sourceTs, raw }) {
  shaCounter += 1;
  const sha = String(shaCounter).padStart(64, "0");
  db.prepare(
    `INSERT INTO runner_lifecycle_event_evidence
       (server_namespace,account_fingerprint,symbol_name,event_type,source_ts_utc,
        signal_id,event_sha256,raw_event_json,first_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).bind(SERVER_NAMESPACE, ACCOUNT_FINGERPRINT, "XAUUSD.ecn", eventType, sourceTs,
    signalId, sha, JSON.stringify(raw), sourceTs).run();
}

function insertClosedTrade(db, { signalId, ts, direction, entry, sl, tp, profit, net, trail }) {
  insertEvent(db, {
    signalId, eventType: "CANDIDATE", sourceTs: ts,
    raw: { event: "CANDIDATE", signal_id: signalId, symbol: "XAUUSD.ecn", digits: 2,
      candidate: { direction, theoretical_entry: entry, sl, tp, risk: Math.abs(entry - sl) } },
  });
  if (trail) {
    insertEvent(db, {
      signalId, eventType: "TRAIL_UPDATE", sourceTs: ts,
      raw: { event: "TRAIL_UPDATE", signal_id: signalId, symbol: "XAUUSD.ecn", ...trail },
    });
  }
  insertEvent(db, {
    signalId, eventType: "TELEGRAM_DEAL_LIFECYCLE", sourceTs: ts,
    raw: { event: "TELEGRAM_DEAL_LIFECYCLE", signal_id: signalId, symbol: "XAUUSD.ecn",
      reason: 4, exit_price: direction === "BUY" ? entry - 5 : entry + 5, profit, net, commission: 0.05, swap: 0 },
  });
}

function seed(db) {
  // Tehran 2026-12-17 13:30: trail stop stayed under entry but price reached TP1.
  insertClosedTrade(db, { signalId: "XAUUSD.ecn:1:BUY", ts: "2026-12-17T10:00:00+00:00",
    direction: "BUY", entry: 3000, sl: 2990, tp: 3040, profit: 3.8, net: 3.75,
    trail: { new_sl: 2995, favorable_extreme: 3012 } });
  // Tehran 2026-12-17 14:30: stop loss.
  insertClosedTrade(db, { signalId: "XAUUSD.ecn:2:SELL", ts: "2026-12-17T11:00:00+00:00",
    direction: "SELL", entry: 3000, sl: 3010, tp: 2960, profit: -4.2, net: -4.25,
    trail: null });
  // Order rejected: no closing deal, so it is not part of any report.
  insertEvent(db, { signalId: "XAUUSD.ecn:3:BUY", eventType: "ORDER_RESULT",
    sourceTs: "2026-12-17T12:00:00+00:00",
    raw: { event: "ORDER_RESULT", signal_id: "XAUUSD.ecn:3:BUY", success: false } });
  // Tehran 2026-12-18 23:30: belongs to 18 Dec, not 17 Dec.
  insertClosedTrade(db, { signalId: "XAUUSD.ecn:4:BUY", ts: "2026-12-18T20:00:00+00:00",
    direction: "BUY", entry: 3000, sl: 2990, tp: 3040, profit: 2.0, net: 1.95,
    trail: { new_sl: 3001, favorable_extreme: 3003 } });
}

test("daily stats use Tehran days, best price target and closed trades only", async () => {
  const { sqlite, db } = makeDb();
  try {
    seed(db);
    const day = await collectReportStats(db, {
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
      startDate: "2026-12-17", endDate: "2026-12-18",
    });
    assert.equal(day.trades, 2);
    assert.equal(day.tp[1], 1);
    assert.equal(day.riskFree, 0);
    assert.equal(day.loss, 1);
    assert.equal(day.grossProfit, -0.4);
    assert.equal(day.netProfit, -0.5);
    const nextDay = await collectReportStats(db, {
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
      startDate: "2026-12-18", endDate: "2026-12-19",
    });
    assert.equal(nextDay.trades, 1);
    assert.equal(nextDay.riskFree, 1);
    assert.equal(nextDay.netProfit, 1.95);
  } finally { sqlite.close(); }
});

test("report text has emoji items on separate lines and no not-traded line", async () => {
  const { sqlite, db } = makeDb();
  try {
    seed(db);
    const stats = await collectReportStats(db, {
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
      startDate: "2026-12-12", endDate: "2026-12-19",
    });
    const fa = renderPerformanceReportText({ reportType: "WEEKLY", startDate: "2026-12-12",
      endDate: "2026-12-19", stats, locale: "fa" });
    const en = renderPerformanceReportText({ reportType: "WEEKLY", startDate: "2026-12-12",
      endDate: "2026-12-19", stats, locale: "en" });
    const lines = fa.split("\n");
    assert.ok(lines.length >= 8);
    assert.match(lines[0], /^🏆 XAUUSD \| گزارش هفتگی$/);
    assert.ok(lines.some((line) => /^🥇 TP1: 1$/.test(line)));
    assert.ok(lines.some((line) => /^🛡️ ریسک‌فری: 1$/.test(line)));
    assert.ok(lines.some((line) => /^🛑 حد ضرر: 1$/.test(line)));
    assert.ok(lines.some((line) => /^📈 معاملات بسته‌شده: 3$/.test(line)));
    assert.ok(lines.some((line) => /^✅ سود خالص با لات 0\.01: \+1\.45 دلار$/.test(line)));
    assert.doesNotMatch(fa, /not traded|بدون معامله|order rejected/i);
    assert.match(en, /^🏆 XAUUSD \| Weekly report$/m);
    assert.match(en, /^✅ Net profit with 0\.01 lot: \+\$1\.45$/m);
  } finally { sqlite.close(); }
});

test("due reports open after Tehran midnight for the previous period", () => {
  // 2026-12-18T20:35Z is Saturday 2026-12-19 00:05 in Tehran.
  const saturday = duePerformanceReports(new Date("2026-12-18T20:35:00Z"));
  assert.deepEqual(saturday.map((item) => [item.reportType, item.periodKey]),
    [["DAILY", "2026-12-18"], ["WEEKLY", "2026-12-12"]]);
  // 2026-12-19T20:35Z is Sunday 2026-12-20 00:05 in Tehran.
  assert.deepEqual(duePerformanceReports(new Date("2026-12-19T20:35:00Z"))
    .map((item) => [item.reportType, item.periodKey]), [["DAILY", "2026-12-19"]]);
  // 2026-12-31T20:35Z is Friday 2027-01-01 00:05 in Tehran.
  assert.deepEqual(duePerformanceReports(new Date("2026-12-31T20:35:00Z"))
    .map((item) => [item.reportType, item.periodKey]),
  [["DAILY", "2026-12-31"], ["MONTHLY", "2026-12"]]);
  assert.equal(duePerformanceReports(new Date("2026-12-19T10:00:00Z")).length, 0);
});

test("a report is posted once to four channels and pinned", async () => {
  const { sqlite, db } = makeDb();
  try {
    seed(db);
    const calls = [];
    let messageId = 900;
    const fetchImpl = async (url, init) => {
      const method = String(url).split("/").pop();
      const body = JSON.parse(init.body);
      calls.push({ method, body });
      if (method === "sendMessage") {
        return new Response(JSON.stringify({ ok: true, result: { message_id: ++messageId } }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true, result: true }), { status: 200 });
    };
    const env = {
      DB: db, RESULT_REPLY_SERVER_NAMESPACE: SERVER_NAMESPACE,
      RESULT_REPLY_ACCOUNT_FINGERPRINT: ACCOUNT_FINGERPRINT,
      TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value",
      ...CHAT_IDS,
    };
    const first = await postPerformanceReport(env, {
      reportType: "WEEKLY", periodKey: "2026-12-12", fetchImpl, now: "2026-12-20T00:00:00Z",
    });
    assert.equal(first.status, "POSTED");
    assert.deepEqual(first.results.map((item) => [item.destinationKey, item.status, item.pin]), [
      ["PUBLIC_FA", "SENT", "PINNED"], ["PUBLIC_EN", "SENT", "PINNED"],
      ["VIP_FA", "SENT", "PINNED"], ["VIP_EN", "SENT", "PINNED"],
    ]);
    assert.deepEqual(calls.map((call) => call.method),
      ["sendMessage", "pinChatMessage", "sendMessage", "pinChatMessage",
        "sendMessage", "pinChatMessage", "sendMessage", "pinChatMessage"]);
    assert.equal(calls[0].body.chat_id, CHAT_IDS.TELEGRAM_PUBLIC_FA_CHAT_ID);
    assert.match(calls[0].body.text, /🥇 TP1: 1/);
    assert.match(calls[2].body.text, /✅ Net profit with 0\.01 lot: \+\$1\.45/);
    assert.equal(calls[1].body.message_id, 901);

    const second = await postPerformanceReport(env, {
      reportType: "WEEKLY", periodKey: "2026-12-12", fetchImpl, now: "2026-12-20T00:01:00Z",
    });
    assert.equal(second.status, "ALREADY_POSTED");
    assert.equal(calls.length, 8);
    const rows = sqlite.prepare("SELECT COUNT(*) AS total FROM performance_report_posts WHERE pinned=1").get();
    assert.equal(rows.total, 4);
  } finally { sqlite.close(); }
});
