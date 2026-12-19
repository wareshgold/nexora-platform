import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { createResultReplyAutoApprover } from "../../src/signals/result-reply-auto-approval.mjs";
import { readRunnerResultReplyEvents } from "../../src/signals/runner-result-reply-source.mjs";
import {
  RESULT_REPLY_DESTINATIONS,
  renderSignalResultReplyText,
  resultReplyTextFor,
} from "../../src/signals/signal-result-reply-text.mjs";
import { reserveResultReplies } from "../../src/signals/verified-result-reply-reservation.mjs";
import { sweepResultReplies } from "../../src/signals/result-reply-sweep.mjs";
import { pipsBetweenPrices, XAUUSD_PIP_CONVENTION_ID } from "../../src/signals/gold-pip-convention.mjs";
import { createResultReplyAdminRoutes } from "../../src/signals/result-reply-admin-route.mjs";
import { deliverTelegramOutboxItem } from "../../src/signals/telegram-outbox-delivery-adapter.mjs";
import { publishRunnerSignals } from "../../src/signals/runner-signal-publication.mjs";
import { runResultReplySweep } from "../../src/diagnostics/result-reply-worker.mjs";
import { createNexoraWorker } from "../../src/worker/create-worker.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0005_signal_publication_attempt_ledger.sql",
  "../../db/migrations/0006_attempt_ledger_evidence_transition_guard.sql",
  "../../db/migrations/0008_runner_lifecycle_event_evidence.sql",
  "../../db/migrations/0010_durable_publication_authorization.sql",
  "../../db/migrations/0011_publication_approval_evidence.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

const CHAT_ID = "-1001234567890";
const ACCOUNT_FINGERPRINT = "sha256:" + "a".repeat(64);
const SERVER_NAMESPACE = "OtetGroup-MT5";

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
  const repository = new D1SignalOutboxRepository(db, {
    now: () => "2026-12-12T09:00:00.000Z",
    newId: () => "pipeline-test-" + (++id),
  });
  return { sqlite, db, repository };
}

async function insertRunnerEvent(db, { signalId, eventType, raw, sha }) {
  await db.prepare(
    `INSERT INTO runner_lifecycle_event_evidence
      (server_namespace,account_fingerprint,symbol_name,event_type,source_ts_utc,
       signal_id,event_sha256,raw_event_json,first_seen_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).bind(SERVER_NAMESPACE, ACCOUNT_FINGERPRINT, "XAUUSD.ecn", eventType,
    "2026-12-12T09:00:00.000Z", signalId, sha, JSON.stringify(raw), "2026-12-12T09:00:00.000Z").run();
}

const ALL_DESTINATIONS = ["PUBLIC_FA", "PUBLIC_EN", "VIP_FA", "VIP_EN"];

async function reserveAndSendOriginal(repository, { signalId }) {
  const reservation = await repository.reserveSignal({
    sourceSystem: "SP2L_V31",
    sourceVersion: "V31-LIVE-1",
    sourceEventId: signalId,
    payload: { text: "XAUUSD BUY 4324.5 SL 4320.5 TP1 4332.5" },
  }, ALL_DESTINATIONS);
  let messageId = 70000;
  for (const row of reservation.deliveries) {
    const lease = await repository.claimDelivery(row.idempotency_key);
    await repository.markSent(row.idempotency_key, lease.leaseToken,
      String(messageId++), CHAT_ID, 200, "c".repeat(64));
  }
  return reservation;
}

test("the runner source maps only approved result events and writes nothing", async () => {
  const ctx = setup();
  try {
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:1:BUY", eventType: "TRAIL_UPDATE", sha: "1".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "XAUUSD.ecn:1:BUY", symbol: "XAUUSD.ecn",
        result_pips: 0, pip_convention_id: "XAUUSD_PIP_0_1" },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:1:BUY", eventType: "TRAIL_UPDATE", sha: "2".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "XAUUSD.ecn:1:BUY", symbol: "XAUUSD.ecn" },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:1:BUY", eventType: "POSITION_LIFECYCLE", sha: "3".repeat(64),
      raw: { event: "POSITION_LIFECYCLE", signal_id: "XAUUSD.ecn:1:BUY", symbol: "XAUUSD.ecn" },
    });
    const before = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM runner_lifecycle_event_evidence",
    ).first();

    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: "PUBLISHED-1", runnerSignalId: "XAUUSD.ecn:1:BUY" }],
    });

    assert.equal(source.status, "OK");
    assert.equal(source.events.length, 1);
    assert.deepEqual(source.events[0], {
      dataClass: "RUNNER_LIFECYCLE",
      eventId: "runner_lifecycle_event_evidence:" + "1".repeat(64),
      sourceRef: "runner_lifecycle_event_evidence:" + "1".repeat(64),
      signalId: "PUBLISHED-1",
      runnerSignalId: "XAUUSD.ecn:1:BUY",
      eventType: "TRAIL_UPDATE",
      kind: "TRAIL_UPDATE",
      rrLevel: null,
      status: "VERIFIED",
      resultPips: 0,
      pipConventionId: "XAUUSD_PIP_0_1",
      evidenceRefs: ["runner_lifecycle_event_evidence:" + "1".repeat(64)],
      occurredAtUtc: "2026-12-12T09:00:00.000Z",
    });
    assert.deepEqual(source.unclassified.map((item) => item.reason).sort(), [
      "RUNNER_EVENT_TYPE_NOT_APPROVED_AS_RESULT",
      "RUNNER_RESULT_PRICE_MISSING",
    ]);
    const after = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM runner_lifecycle_event_evidence",
    ).first();
    assert.equal(after.total, before.total);
  } finally { ctx.sqlite.close(); }
});

test("stored Runner evidence reserves a VIP reply and stays out of public", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveAndSendOriginal(ctx.repository, { signalId: "SIG-RUNNER-1" });
    await insertRunnerEvent(ctx.db, {
      signalId: "SIG-RUNNER-1", eventType: "TRAILING_EXIT", sha: "4".repeat(64),
      raw: { event: "TRAILING_EXIT", signal_id: "SIG-RUNNER-1", symbol: "XAUUSD.ecn",
        result_pips: 0, pip_convention_id: "XAUUSD_PIP_0_1" },
    });

    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: reservation.signalId, runnerSignalId: "SIG-RUNNER-1" }],
    });
    const replies = await reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: RESULT_REPLY_DESTINATIONS,
      events: source.events,
      textFor: resultReplyTextFor,
    });

    assert.equal(replies.length, 4);
    const reserved = replies.filter((reply) => reply.reserved === true);
    assert.deepEqual(reserved.map((reply) => reply.destinationKey).sort(), ["VIP_EN", "VIP_FA"]);
    assert.ok(reserved.every((reply) => reply.sourceEventId.includes(":RESULT:v1:VIP_FA:RISK_FREE") ===
      (reply.destinationKey === "VIP_FA")));
    for (const reply of replies.filter((item) => item.destinationKey.startsWith("PUBLIC"))) {
      assert.equal(reply.reserved, false);
      assert.equal(reply.reason, "NO_TARGET_REACHED_RISK_FREE");
    }

    const vipFa = reserved.find((reply) => reply.destinationKey === "VIP_FA");
    assert.equal(vipFa.replyToMessageId, "70002");
    const stored = await ctx.db.prepare(
      `SELECT e.payload_json FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id WHERE d.idempotency_key=?`,
    ).bind(vipFa.idempotencyKey).first();
    const payload = JSON.parse(stored.payload_json);
    assert.equal(payload.replyToMessageId, "70002");
    assert.equal(payload.result.kind, "RISK_FREE");
    assert.match(payload.text, /^⚡️ XAUUSD \| نتیجه سیگنال\n🛡️ نتیجه: ریسک‌فری \(بدون ضرر\)\n📊 پیپ: 0\n🔖 شناسه سیگنال: /);
    assert.equal(vipFa.signalId, reservation.signalId);
    assert.notEqual(vipFa.updateSignalId, reservation.signalId);
  } finally { ctx.sqlite.close(); }
});

test("a result reply is authorized without owner approval and can be claimed", async () => {
  const ctx = setup();
  try {
    const sent = await reserveAndSendOriginal(ctx.repository, { signalId: "SIG-AUTO-1" });
    await insertRunnerEvent(ctx.db, {
      signalId: "SIG-AUTO-1", eventType: "TRAIL_UPDATE", sha: "5".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "SIG-AUTO-1", symbol: "XAUUSD.ecn",
        result_pips: 3, pip_convention_id: "XAUUSD_PIP_0_1" },
    });
    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: sent.signalId, runnerSignalId: "SIG-AUTO-1" }],
    });
    const replies = await reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: RESULT_REPLY_DESTINATIONS,
      events: source.events,
      textFor: resultReplyTextFor,
    });
    const vip = replies.find((reply) => reply.destinationKey === "VIP_FA");
    assert.equal(vip.reserved, true);

    const row = await ctx.db.prepare(
      `SELECT d.id,d.destination_key,d.idempotency_key,e.source_system,e.source_version,
              e.source_event_id,e.payload_json,e.payload_sha256
         FROM signal_publication_deliveries d
         JOIN signal_publication_events e ON e.id=d.signal_id
        WHERE d.idempotency_key=?`,
    ).bind(vip.idempotencyKey).first();
    const delivery = {
      deliveryId: row.id,
      idempotencyKey: row.idempotency_key,
      destinationKey: row.destination_key,
      sourceSystem: row.source_system,
      sourceVersion: row.source_version,
      sourceEventId: row.source_event_id,
      payload: JSON.parse(row.payload_json),
      payloadSha256: row.payload_sha256,
    };

    let authorizationId = 0;
    const approve = createResultReplyAutoApprover({
      db: ctx.db,
      now: () => "2026-12-12T09:00:00.000Z",
      newId: () => "auto-auth-" + (++authorizationId),
    });
    assert.equal(await approve(delivery), true);
    assert.equal(await approve(delivery), true);

    const authorizations = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_authorizations",
    ).first();
    assert.equal(authorizations.total, 1);

    const lease = await ctx.repository.claimAuthorizedDelivery(vip.idempotencyKey);
    assert.ok(lease);
  } finally { ctx.sqlite.close(); }
});

test("the automatic authorizer ignores a payload without a recorded result", async () => {
  const ctx = setup();
  try {
    const approve = createResultReplyAutoApprover({ db: ctx.db });
    assert.equal(await approve({
      deliveryId: "d1", idempotencyKey: "nexora-delivery-v1:" + "b".repeat(64),
      destinationKey: "PUBLIC_FA", sourceSystem: "S", sourceVersion: "V",
      sourceEventId: "SIG-1", payload: { text: "signal" }, payloadSha256: "c".repeat(64),
    }), false);
    const authorizations = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_authorizations",
    ).first();
    assert.equal(authorizations.total, 0);
  } finally { ctx.sqlite.close(); }
});

test("every destination gets its own reply text in the same format", () => {
  const outcome = { kind: "RR_REACHED", highestRrReached: 2, resultPips: 400, signalId: "SIG-9" };
  for (const destination of RESULT_REPLY_DESTINATIONS) {
    const text = renderSignalResultReplyText(outcome, destination.destinationKey);
    const lines = text.split("\n");
    assert.equal(lines.length, 4);
    assert.match(lines[0], /^⚡️ XAUUSD \| /);
    assert.match(lines[1], /^🎯 /);
    assert.match(lines[1], /: TP2$/);
    assert.equal(lines[2], destination.destinationKey.endsWith("_EN") ? "📊 Pips: +400" : "📊 پیپ: +400");
    assert.match(lines[3], /^🔖 /);
    assert.match(lines[3], /: SIG-9$/);
    assert.doesNotMatch(text, /<[a-z/]/i);
  }
  assert.notEqual(
    renderSignalResultReplyText(outcome, "PUBLIC_FA"),
    renderSignalResultReplyText(outcome, "PUBLIC_EN"),
  );
  assert.throws(() => renderSignalResultReplyText({ kind: "LOSS", resultPips: -40 }, "VIP_FA"),
    /invalid_signal_id/);
});

test("a runner result event needs a source reference", async () => {
  const ctx = setup();
  try {
    await assert.rejects(() => reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      events: [{ dataClass: "RUNNER_LIFECYCLE", signalId: "SIG-1" }],
      textFor: () => "text",
    }), /runner_result_event_requires_source_ref/);
  } finally { ctx.sqlite.close(); }
});

test("10 points of gold is 1 pip", () => {
  assert.equal(pipsBetweenPrices({ entry: 3000, price: 3001, direction: "BUY" }), 10);
  assert.equal(pipsBetweenPrices({ entry: 3001, price: 3000, direction: "SELL" }), 10);
  assert.equal(pipsBetweenPrices({ entry: 3000, price: 2990, direction: "BUY" }), -100);
  assert.equal(pipsBetweenPrices({ entry: 3000, price: 3000, direction: "BUY" }), 0);
  assert.throws(() => pipsBetweenPrices({ entry: 3000, price: 3001, direction: "HOLD" }),
    /invalid_direction/);
});

test("a recorded price at the RR1 level records TP1 from the candidate levels", async () => {
  const ctx = setup();
  try {
    const profileRaw = { event: "CANDIDATE", signal_id: "XAUUSD.ecn:9001:BUY", symbol: "XAUUSD.ecn",
      digits: 2, candidate: { direction: "BUY", theoretical_entry: 3000, sl: 2990, tp: 3040, risk: 10 } };
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9001:BUY", eventType: "CANDIDATE", sha: "9".repeat(64), raw: profileRaw,
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9001:BUY", eventType: "TRAIL_UPDATE", sha: "a".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "XAUUSD.ecn:9001:BUY", symbol: "XAUUSD.ecn",
        old_sl: 2990, new_sl: 3010 },
    });

    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: "PUBLISHED-9", runnerSignalId: "XAUUSD.ecn:9001:BUY" }],
    });

    assert.equal(source.events.length, 1);
    assert.equal(source.events[0].kind, "RR_REACHED");
    assert.equal(source.events[0].rrLevel, 1);
    assert.equal(source.events[0].resultPips, 100);
    assert.equal(source.events[0].pipConventionId, XAUUSD_PIP_CONVENTION_ID);
    assert.deepEqual(source.unclassified.map((item) => item.eventType), ["CANDIDATE"]);
  } finally { ctx.sqlite.close(); }
});

test("a target reached by the favorable price extreme wins over the lower trail stop", async () => {
  const ctx = setup();
  try {
    const id = "XAUUSD.ecn:9011:BUY";
    await insertRunnerEvent(ctx.db, {
      signalId: id, eventType: "CANDIDATE", sha: "1".repeat(63) + "a",
      raw: { event: "CANDIDATE", signal_id: id, symbol: "XAUUSD.ecn", digits: 2,
        candidate: { direction: "BUY", theoretical_entry: 3000, sl: 2990, tp: 3040, risk: 10 } },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: id, eventType: "TRAIL_UPDATE", sha: "1".repeat(63) + "b",
      raw: { event: "TRAIL_UPDATE", signal_id: id, symbol: "XAUUSD.ecn",
        new_sl: 2995, favorable_extreme: 3012 },
    });
    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: "PUBLISHED-12", runnerSignalId: id }],
    });
    assert.equal(source.events.length, 1);
    assert.equal(source.events[0].kind, "RR_REACHED");
    assert.equal(source.events[0].rrLevel, 1);
    assert.equal(source.events[0].resultPips, 100);
  } finally { ctx.sqlite.close(); }
});

test("a trailing price at the entry records Risk Free with 0 pips", async () => {
  const ctx = setup();
  try {
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9002:SELL", eventType: "CANDIDATE", sha: "b".repeat(64),
      raw: { event: "CANDIDATE", signal_id: "XAUUSD.ecn:9002:SELL", symbol: "XAUUSD.ecn", digits: 2,
        candidate: { direction: "SELL", theoretical_entry: 3000, sl: 3010, tp: 2960, risk: 10 } },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9002:SELL", eventType: "TRAILING_EXIT", sha: "c".repeat(64),
      raw: { event: "TRAILING_EXIT", signal_id: "XAUUSD.ecn:9002:SELL", symbol: "XAUUSD.ecn",
        close_price: 2999.8 },
    });

    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: "PUBLISHED-10", runnerSignalId: "XAUUSD.ecn:9002:SELL" }],
    });

    assert.equal(source.events.length, 1);
    assert.equal(source.events[0].kind, "RISK_FREE");
    assert.equal(source.events[0].resultPips, 0);
    assert.equal(source.events[0].rrLevel, null);
  } finally { ctx.sqlite.close(); }
});

test("a trailing price below the entry is unclassified and reserves nothing", async () => {
  const ctx = setup();
  try {
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9003:BUY", eventType: "CANDIDATE", sha: "d".repeat(64),
      raw: { event: "CANDIDATE", signal_id: "XAUUSD.ecn:9003:BUY", symbol: "XAUUSD.ecn", digits: 2,
        candidate: { direction: "BUY", theoretical_entry: 3000, sl: 2990, tp: 3040, risk: 10 } },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:9003:BUY", eventType: "TRAIL_UPDATE", sha: "e".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "XAUUSD.ecn:9003:BUY", symbol: "XAUUSD.ecn", new_sl: 2995 },
    });

    const source = await readRunnerResultReplyEvents(ctx.db, {
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      links: [{ originalSignalId: "PUBLISHED-11", runnerSignalId: "XAUUSD.ecn:9003:BUY" }],
    });

    assert.equal(source.events.length, 0);
    assert.deepEqual(source.unclassified.map((item) => item.reason),
      ["RUNNER_EVENT_TYPE_NOT_APPROVED_AS_RESULT", "TRAILING_PRICE_BELOW_ENTRY"]);
  } finally { ctx.sqlite.close(); }
});

const CANDIDATE = (signalId, overrides = {}) => ({
  event: "CANDIDATE",
  signal_id: signalId,
  symbol: "XAUUSD.ecn",
  execution_semantics: "PENDING_LIMIT_RESEARCH",
  candidate: {
    signal_id: signalId, symbol: "XAUUSD.ecn", direction: "BUY",
    theoretical_entry: 3000, sl: 2990, tp: 3040, risk: 10, volume: 0.01,
    trigger_time: 1796803200, ...overrides,
  },
});

const ORDER_RESULT = (signalId, ticket) => ({
  event: "ORDER_RESULT",
  signal_id: signalId,
  symbol: "XAUUSD.ecn",
  success: true,
  demo_only: true,
  tracked_order: ticket,
  result: { ok: true, order: ticket },
});

test("an accepted Runner candidate publishes one signal event per channel", async () => {
  const ctx = setup();
  try {
    const signalId = "XAUUSD.ecn:7100:BUY";
    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "CANDIDATE", sha: "f".repeat(64), raw: CANDIDATE(signalId),
    });
    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "ORDER_RESULT", sha: "1".repeat(63) + "2",
      raw: ORDER_RESULT(signalId, 987654321),
    });

    const first = await publishRunnerSignals({
      db: ctx.db, repository: ctx.repository,
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
    });
    assert.equal(first.status, "OK");
    assert.equal(first.candidates, 1);
    assert.deepEqual(first.published.map((item) => item.destinationKey).sort(), ["PUBLIC_EN", "PUBLIC_FA", "VIP_EN", "VIP_FA"]);
    assert.deepEqual(first.published.map((item) => item.sourceEventId).sort(), [
      signalId + ":SIGNAL:v1:PUBLIC_EN",
      signalId + ":SIGNAL:v1:PUBLIC_FA",
      signalId + ":SIGNAL:v1:VIP_EN",
      signalId + ":SIGNAL:v1:VIP_FA",
    ]);

    const fa = await ctx.db.prepare(
      `SELECT e.payload_json FROM signal_publication_deliveries d
        JOIN signal_publication_events e ON e.id=d.signal_id
       WHERE d.destination_key='VIP_FA'`,
    ).first();
    const payload = JSON.parse(fa.payload_json);
    assert.equal(payload.parseMode, "HTML");
    assert.match(payload.text, /سیگنال طلا/);
    assert.match(payload.text, /RR1/);
    assert.equal(payload.replyToMessageId, undefined);
    assert.equal(payload.signal.signalId, signalId);
    assert.equal(payload.signal.entry, "3000.00");

    const second = await publishRunnerSignals({
      db: ctx.db, repository: ctx.repository,
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
    });
    assert.deepEqual(
      second.published.map((item) => item.eventId).sort(),
      first.published.map((item) => item.eventId).sort(),
    );
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 4);
  } finally { ctx.sqlite.close(); }
});

test("a scheduled run publishes the signal, sends VIP replies and a public result post", async () => {
  const ctx = setup();
  try {
    const signalId = "XAUUSD.ecn:7200:BUY";
    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "CANDIDATE", sha: "2".repeat(63) + "3", raw: CANDIDATE(signalId),
    });
    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "ORDER_RESULT", sha: "3".repeat(63) + "4",
      raw: ORDER_RESULT(signalId, 555000111),
    });
    const publication = await publishRunnerSignals({
      db: ctx.db, repository: ctx.repository,
      serverNamespace: SERVER_NAMESPACE, accountFingerprint: ACCOUNT_FINGERPRINT,
    });
    assert.equal(publication.published.length, 4);

    // Each VIP channel sent its own original signal message.
    let messageId = 61000;
    for (const item of publication.published) {
      const lease = await ctx.repository.claimDelivery(item.idempotencyKey);
      await ctx.repository.markSent(item.idempotencyKey, lease.leaseToken,
        String(messageId++), CHAT_ID, 200, "d".repeat(64));
    }

    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "TRAIL_UPDATE", sha: "4".repeat(63) + "5",
      raw: { event: "TRAIL_UPDATE", signal_id: signalId, symbol: "XAUUSD.ecn",
        old_sl: 2990, new_sl: 3010 },
    });

    const bodies = [];
    const run = await runResultReplySweep({
      DB: ctx.db,
      RESULT_REPLY_SERVER_NAMESPACE: SERVER_NAMESPACE,
      RESULT_REPLY_ACCOUNT_FINGERPRINT: ACCOUNT_FINGERPRINT,
      RESULT_REPLY_AUTO_DELIVER: "true",
      TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value",
      TELEGRAM_PUBLIC_FA_CHAT_ID: CHAT_ID,
      TELEGRAM_PUBLIC_EN_CHAT_ID: CHAT_ID,
      TELEGRAM_VIP_FA_CHAT_ID: CHAT_ID,
      TELEGRAM_VIP_EN_CHAT_ID: CHAT_ID,
    }, {
      fetchImpl: async (url, init) => {
        assert.match(String(url), /\/sendMessage$/);
        bodies.push(JSON.parse(init.body));
        return new Response(JSON.stringify({
          ok: true,
          result: { message_id: 63000 + bodies.length, date: 1796803200,
            chat: { id: Number(CHAT_ID), type: "channel" } },
        }), { status: 200 });
      },
    });

    assert.equal(run.status, "OK");
    const resultReplies = run.replies.filter((reply) => reply.reserved);
    assert.deepEqual(resultReplies.map((reply) => reply.destinationKey).sort(),
      ["PUBLIC_EN", "PUBLIC_FA", "VIP_EN", "VIP_FA"]);
    assert.equal(resultReplies.filter((reply) => reply.standalone === true).length, 0);
    assert.equal(run.delivered, 4);
    assert.ok(run.deliveries.every((item) => item.state === "SENT"));
    assert.equal(bodies.length, 4);
    for (const reply of resultReplies) {
      assert.ok(["61000", "61001", "61002", "61003"].includes(String(reply.replyToMessageId)));
    }
    for (const body of bodies) {
      assert.match(body.text, /TP1/);
      assert.equal(body.parse_mode, undefined);
    }
  } finally { ctx.sqlite.close(); }
});

test("a sweep links a published signal by its own source event id", async () => {
  const ctx = setup();
  try {
    const sent = await reserveAndSendOriginal(ctx.repository, { signalId: "XAUUSD.ecn:4242:SELL" });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:4242:SELL", eventType: "TRAILING_EXIT", sha: "6".repeat(64),
      raw: { event: "TRAILING_EXIT", signal_id: "XAUUSD.ecn:4242:SELL", symbol: "XAUUSD.ecn",
        result_pips: 0, pip_convention_id: "XAUUSD_PIP_0_1" },
    });
    await insertRunnerEvent(ctx.db, {
      signalId: "XAUUSD.ecn:5555:BUY", eventType: "TRAIL_UPDATE", sha: "7".repeat(64),
      raw: { event: "TRAIL_UPDATE", signal_id: "XAUUSD.ecn:5555:BUY", symbol: "XAUUSD.ecn",
        result_pips: 0, pip_convention_id: "XAUUSD_PIP_0_1" },
    });

    const sweep = await sweepResultReplies({
      db: ctx.db,
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
    });

    assert.equal(sweep.status, "OK");
    assert.equal(sweep.linked, 1);
    assert.deepEqual(sweep.unlinked, [{ runnerSignalId: "XAUUSD.ecn:5555:BUY", reason: "PUBLISHED_SIGNAL_NOT_FOUND" }]);
    assert.deepEqual(
      sweep.replies.filter((reply) => reply.reserved).map((reply) => reply.destinationKey).sort(),
      ["VIP_EN", "VIP_FA"],
    );
    assert.ok(sweep.replies.filter((reply) => reply.reserved)
      .every((reply) => reply.signalId === "XAUUSD.ecn:4242:SELL"));
    assert.ok(sweep.replies.filter((reply) => reply.reserved)
      .every((reply) => reply.updateSignalId !== sent.signalId));
  } finally { ctx.sqlite.close(); }
});

test("a stored Runner risk-free result is sent as a reply to the VIP channel", async () => {
  const ctx = setup();
  try {
    const signalId = "XAUUSD.ecn:7777:BUY";
    const sent = await reserveAndSendOriginal(ctx.repository, { signalId });
    await insertRunnerEvent(ctx.db, {
      signalId, eventType: "RISK_FREE_FINAL_EXIT", sha: "8".repeat(64),
      raw: { event: "RISK_FREE_FINAL_EXIT", signal_id: signalId, symbol: "XAUUSD.ecn",
        result_pips: 0, pip_convention_id: "XAUUSD_PIP_0_1" },
    });

    const route = createResultReplyAdminRoutes();
    const chatIds = {
      TELEGRAM_PUBLIC_FA_CHAT_ID: CHAT_ID,
      TELEGRAM_PUBLIC_EN_CHAT_ID: CHAT_ID,
      TELEGRAM_VIP_FA_CHAT_ID: CHAT_ID,
      TELEGRAM_VIP_EN_CHAT_ID: CHAT_ID,
    };
    const response = await route["POST /admin/api/signals/results/replies/reserve"].handler(
      new Request("https://isolated.example/admin/api/signals/results/replies/reserve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          serverNamespace: SERVER_NAMESPACE,
          accountFingerprint: ACCOUNT_FINGERPRINT,
          signals: [{ sourceEventId: signalId }],
        }),
      }),
      { DB: ctx.db, ...chatIds },
      { permission: "signals:results:reserve", roles: ["owner"], principalId: "owner-1" },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.replies.length, 4);
    const reserved = body.replies.filter((reply) => reply.reserved);
    assert.deepEqual(reserved.map((reply) => reply.destinationKey).sort(), ["VIP_EN", "VIP_FA"]);
    assert.ok(reserved.every((reply) => reply.signalId === sent.signalId));

    const approve = createResultReplyAutoApprover({ db: ctx.db });
    const sentBodies = [];
    for (const reply of reserved) {
      const result = await deliverTelegramOutboxItem({
        db: ctx.db,
        repository: ctx.repository,
        idempotencyKey: reply.idempotencyKey,
        botToken: "123456789:synthetic_test_token_value",
        destinationChatIds: {
          PUBLIC_FA: CHAT_ID, PUBLIC_EN: CHAT_ID, VIP_FA: CHAT_ID, VIP_EN: CHAT_ID,
        },
        fetchImpl: async (url, init) => {
          assert.match(String(url), /\/sendMessage$/);
          assert.doesNotMatch(String(url), /editMessage/);
          sentBodies.push(JSON.parse(init.body));
          return new Response(JSON.stringify({
            ok: true,
            result: { message_id: 99000 + sentBodies.length, date: 1796803200,
              chat: { id: Number(CHAT_ID), type: "channel" } },
          }), { status: 200 });
        },
        authorizeDelivery: (delivery) => approve(delivery),
      });
      assert.equal(result.state, "SENT");
    }

    assert.equal(sentBodies.length, 2);
    for (const payload of sentBodies) {
      assert.equal(payload.chat_id, CHAT_ID);
      assert.ok(["70002", "70003"].includes(String(payload.reply_parameters.message_id)));
      assert.ok(payload.text.includes("ریسک‌فری") || payload.text.includes("Risk free"));
      assert.equal(payload.parse_mode, undefined);
    }
    const sentRows = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_deliveries WHERE status='SENT'",
    ).first();
    assert.equal(sentRows.total, 6);
  } finally { ctx.sqlite.close(); }
});

test("the scheduled sweep does nothing until its account bindings are set", async () => {
  const ctx = setup();
  try {
    assert.equal((await runResultReplySweep({ DB: ctx.db })).status, "SWEEP_NOT_CONFIGURED");
    assert.equal((await runResultReplySweep({})).status, "DATABASE_NOT_CONFIGURED");
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 0);
  } finally { ctx.sqlite.close(); }
});

test("the Worker mounts the result reply routes only with the explicit opt-in", async () => {
  const repository = {
    async writeAuditEvent() {},
    async findActiveAdminByEmail() { return null; },
    async findActiveSession() { return null; },
  };
  const request = () => new Request("https://isolated.example/admin/api/signals/results/replies/reserve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      serverNamespace: SERVER_NAMESPACE,
      accountFingerprint: ACCOUNT_FINGERPRINT,
      signals: [{ sourceEventId: "NEXORA-SIGNAL-1", runnerSignalId: "XAUUSD.ecn:1:BUY" }],
    }),
  });

  const closed = createNexoraWorker({
    repositoryFactory: () => repository,
    async dispatchTelegramUpdate() {},
  });
  assert.equal((await closed.fetch(request(), { DB: { isolated: true } })).status, 404);

  const enabled = createNexoraWorker({
    repositoryFactory: () => repository,
    async dispatchTelegramUpdate() {},
    enableResultReply: true,
  });
  const response = await enabled.fetch(request(), { DB: { isolated: true } });
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "access_authentication_required" });
});

test("the Worker mounts one delivery route when both opt-ins are on", async () => {
  const worker = createNexoraWorker({
    repositoryFactory: () => ({
      async writeAuditEvent() {},
      async findActiveAdminByEmail() { return null; },
      async findActiveSession() { return null; },
    }),
    async dispatchTelegramUpdate() {},
    enableTelegramOutboxDelivery: true,
    telegramOutboxDeliveryOptions: {
      authorizeDelivery: async () => false,
      fetchImpl: async () => { throw new Error("must_not_send"); },
    },
    enableResultReply: true,
    resultReplyOptions: { delivery: { fetchImpl: async () => { throw new Error("must_not_send"); } } },
  });
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/deliver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "nexora-delivery-v1:" + "a".repeat(64) }),
  }), { DB: { isolated: true } });
  assert.equal(response.status, 401);
});
