import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { reserveResultReplies } from "../../src/signals/verified-result-reply-reservation.mjs";
import {
  buildSignalResultUpdatePayload,
  reserveSignalResultUpdate,
  resolveSignalResultReplyTarget,
  signalResultUpdateSourceEventId,
} from "../../src/signals/signal-result-followup.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0004_signal_publication_outbox.sql",
  "../../db/migrations/0005_signal_publication_attempt_ledger.sql",
  "../../db/migrations/0006_attempt_ledger_evidence_transition_guard.sql",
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

const CHAT_ID = "-1001234567890";

function setup() {
  const { sqlite, db } = makeD1();
  let id = 0;
  const repository = new D1SignalOutboxRepository(db, {
    now: () => "2026-12-12T09:00:00.000Z",
    newId: () => "followup-test-" + (++id),
    leaseMs: 30_000,
    retryDelayMs: 60_000,
    maxAttempts: 2,
  });
  return { sqlite, db, repository };
}

async function reserveOriginal(repository, eventId = "NEXORA-SIGNAL-000001") {
  const reservation = await repository.reserveSignal({
    sourceSystem: "SP2L_V31",
    sourceVersion: "V31-SYNTHETIC-1",
    sourceEventId: eventId,
    payload: { text: "XAUUSD BUY 4324.5 SL 4320.5 TP1 4332.5", parseMode: "HTML" },
  }, ["PUBLIC_FA", "VIP_FA"]);
  return reservation;
}

async function markSent(repository, reservation, destinationKey, messageId) {
  const row = reservation.deliveries.find((item) => item.destination_key === destinationKey);
  const lease = await repository.claimDelivery(row.idempotency_key);
  await repository.markSent(
    row.idempotency_key,
    lease.leaseToken,
    messageId,
    CHAT_ID,
    200,
    "c".repeat(64),
  );
  return row.idempotency_key;
}

const tp2 = Object.freeze({
  kind: "RR_REACHED",
  highestRrReached: 2,
  resultPips: 400,
  pipConventionId: "XAUUSD_PIP_0_1",
  evidenceRefs: Object.freeze(["runner:event:tp2"]),
});

const tp1 = Object.freeze({
  kind: "RR_REACHED",
  highestRrReached: 1,
  resultPips: 200,
  pipConventionId: "XAUUSD_PIP_0_1",
  evidenceRefs: Object.freeze(["runner:event:tp1"]),
});

test("the reply target is the Telegram message of the original sent signal", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");

    const target = await resolveSignalResultReplyTarget(ctx.db, {
      signalId: reservation.signalId,
      destinationKey: "PUBLIC_FA",
    });
    assert.deepEqual(target, {
      sourceSystem: "SP2L_V31",
      sourceVersion: "V31-SYNTHETIC-1",
      sourceEventId: "NEXORA-SIGNAL-000001",
      chatId: CHAT_ID,
      messageId: "78123",
    });

    const vipTarget = await resolveSignalResultReplyTarget(ctx.db, {
      signalId: reservation.signalId,
      destinationKey: "VIP_FA",
    });
    assert.equal(vipTarget, null);
  } finally { ctx.sqlite.close(); }
});

test("a result update is a new Outbox event that replies to the original signal", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    const originalKey = await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");

    const update = await reserveSignalResultUpdate({
      db: ctx.db,
      repository: ctx.repository,
      originalSignalId: reservation.signalId,
      destinationKey: "PUBLIC_FA",
      outcome: tp2,
      text: "XAUUSD BUY — TP2 reached",
      parseMode: "HTML",
    });

    assert.equal(update.reserved, true);
    assert.equal(update.destinationKey, "PUBLIC_FA");
    assert.equal(update.replyToMessageId, "78123");
    assert.equal(update.replyToChatId, CHAT_ID);
    assert.equal(update.sourceEventId, "NEXORA-SIGNAL-000001:RESULT:v1:PUBLIC_FA:RR_REACHED:TP2");
    assert.equal(update.status, "RESERVED");
    assert.notEqual(update.signalId, reservation.signalId);
    assert.notEqual(update.idempotencyKey, originalKey);

    const stored = await ctx.db.prepare(
      "SELECT payload_json FROM signal_publication_events WHERE id=?",
    ).bind(update.signalId).first();
    const payload = JSON.parse(stored.payload_json);
    assert.equal(payload.text, "XAUUSD BUY — TP2 reached");
    assert.equal(payload.parseMode, "HTML");
    assert.equal(payload.replyToMessageId, "78123");
    assert.equal(payload.replyToChatId, CHAT_ID);
    assert.deepEqual(payload.result, {
      signalId: reservation.signalId,
      kind: "RR_REACHED",
      highestRrReached: 2,
      resultPips: 400,
      pipConventionId: "XAUUSD_PIP_0_1",
      evidenceRefs: ["runner:event:tp2"],
    });

    const original = await ctx.db.prepare(
      "SELECT status,telegram_message_id,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(originalKey).first();
    assert.equal(original.status, "SENT");
    assert.equal(original.telegram_message_id, "78123");
    assert.equal(original.attempts, 1);
  } finally { ctx.sqlite.close(); }
});

test("repeating the same recorded result reserves the same update delivery", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");
    const input = {
      db: ctx.db,
      repository: ctx.repository,
      originalSignalId: reservation.signalId,
      destinationKey: "PUBLIC_FA",
      outcome: tp2,
      text: "XAUUSD BUY — TP2 reached",
    };
    const first = await reserveSignalResultUpdate(input);
    const second = await reserveSignalResultUpdate(input);
    assert.equal(second.idempotencyKey, first.idempotencyKey);
    assert.equal(second.signalId, first.signalId);
  } finally { ctx.sqlite.close(); }
});

test("a later target level records a separate update instead of editing the earlier reply", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");
    const base = {
      db: ctx.db,
      repository: ctx.repository,
      originalSignalId: reservation.signalId,
      destinationKey: "PUBLIC_FA",
    };
    const first = await reserveSignalResultUpdate({ ...base, outcome: tp1, text: "TP1 reached" });
    const second = await reserveSignalResultUpdate({ ...base, outcome: tp2, text: "TP2 reached" });
    assert.notEqual(second.sourceEventId, first.sourceEventId);
    assert.notEqual(second.idempotencyKey, first.idempotencyKey);
    assert.equal(second.replyToMessageId, "78123");

    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 3);
  } finally { ctx.sqlite.close(); }
});

test("a signal that was not sent to a destination has no reply target", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    const update = await reserveSignalResultUpdate({
      db: ctx.db,
      repository: ctx.repository,
      originalSignalId: reservation.signalId,
      destinationKey: "PUBLIC_FA",
      outcome: tp2,
      text: "TP2 reached",
    });
    assert.equal(update.reserved, false);
    assert.equal(update.reason, "ORIGINAL_SIGNAL_NOT_SENT_TO_DESTINATION");
  } finally { ctx.sqlite.close(); }
});

test("the update payload rejects a reply target without a valid message identity", () => {
  const replyTarget = { chatId: CHAT_ID, messageId: "0" };
  assert.throws(() => buildSignalResultUpdatePayload({
    originalSignalId: "signal-1", replyTarget, outcome: tp1, text: "TP1 reached",
  }), /invalid_reply_to_message_id/);
  assert.throws(() => buildSignalResultUpdatePayload({
    originalSignalId: "signal-1", replyTarget: { chatId: "channel", messageId: "78123" },
    outcome: tp1, text: "TP1 reached",
  }), /invalid_reply_to_chat_id/);
});

test("verified public results reserve one reply per signal and skip the rest", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");
    const replies = await reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: [{ destinationKey: "PUBLIC_FA", audience: "PUBLIC" }],
      textFor: (outcome) => `Reached TP${outcome.highestRrReached}`,
      events: [
        {
          dataClass: "SYNTHETIC", signalId: reservation.signalId, eventId: "e1", status: "VERIFIED",
          kind: "RR_REACHED", rrLevel: 2, resultPips: 400, pipConventionId: "XAUUSD_PIP_0_1",
          evidenceRefs: ["runner:event:tp2"], occurredAtUtc: "2026-12-12T09:00:00.000Z",
        },
        {
          dataClass: "SYNTHETIC", signalId: "UNSENT-SIGNAL", eventId: "e2", status: "VERIFIED",
          kind: "STOP_LOSS_REACHED", resultPips: -50, pipConventionId: "XAUUSD_PIP_0_1",
          evidenceRefs: ["runner:event:sl"], occurredAtUtc: "2026-12-12T09:01:00.000Z",
        },
      ],
    });

    assert.equal(replies.length, 2);
    const eligible = replies.find((reply) => reply.signalId === reservation.signalId);
    assert.equal(eligible.reserved, true);
    assert.equal(eligible.replyToMessageId, "78123");
    assert.equal(eligible.sourceEventId, "NEXORA-SIGNAL-000001:RESULT:v1:PUBLIC_FA:RR_REACHED:TP2");
    assert.deepEqual(
      replies.find((reply) => reply.signalId === "UNSENT-SIGNAL"),
      {
        signalId: "UNSENT-SIGNAL", destinationKey: "PUBLIC_FA",
        reserved: false, reason: "NO_TARGET_REACHED_STOP_LOSS",
      },
    );
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 2);
  } finally { ctx.sqlite.close(); }
});

test("result replies reject an event without a supported data class", async () => {
  const ctx = setup();
  try {
    await assert.rejects(() => reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      events: [{ dataClass: "LIVE", signalId: "live-1" }],
      textFor: () => "Reached TP1",
    }), /unsupported_result_reply_event_data_class/);
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 0);
  } finally { ctx.sqlite.close(); }
});

test("VIP receives a reply for every result while public skips a stop loss", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");
    await markSent(ctx.repository, reservation, "VIP_FA", "88001");
    const replies = await reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: [
        { destinationKey: "PUBLIC_FA", audience: "PUBLIC" },
        { destinationKey: "VIP_FA", audience: "VIP" },
      ],
      textFor: (outcome, destinationKey) => `${destinationKey}: ${outcome.kind}`,
      events: [{
        dataClass: "SYNTHETIC", signalId: reservation.signalId, eventId: "e-loss", status: "VERIFIED",
        kind: "STOP_LOSS_REACHED", resultPips: -40, pipConventionId: "XAUUSD_PIP_0_1",
        evidenceRefs: ["runner:event:sl"], occurredAtUtc: "2026-12-12T09:00:00.000Z",
      }],
    });

    assert.equal(replies.length, 2);
    const vip = replies.find((reply) => reply.destinationKey === "VIP_FA");
    assert.equal(vip.reserved, true);
    assert.equal(vip.replyToMessageId, "88001");
    assert.equal(vip.sourceEventId, "NEXORA-SIGNAL-000001:RESULT:v1:VIP_FA:LOSS");
    assert.deepEqual(
      replies.find((reply) => reply.destinationKey === "PUBLIC_FA"),
      {
        signalId: reservation.signalId, destinationKey: "PUBLIC_FA",
        reserved: false, reason: "NO_TARGET_REACHED_STOP_LOSS",
      },
    );
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 2);
  } finally { ctx.sqlite.close(); }
});

test("a reached target reserves a separate reply for public and for VIP", async () => {
  const ctx = setup();
  try {
    const reservation = await reserveOriginal(ctx.repository);
    await markSent(ctx.repository, reservation, "PUBLIC_FA", "78123");
    await markSent(ctx.repository, reservation, "VIP_FA", "88001");
    const replies = await reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: [
        { destinationKey: "PUBLIC_FA", audience: "PUBLIC" },
        { destinationKey: "VIP_FA", audience: "VIP" },
      ],
      textFor: (outcome, destinationKey) => `${destinationKey}: TP${outcome.highestRrReached}`,
      events: [{
        dataClass: "SYNTHETIC", signalId: reservation.signalId, eventId: "e-tp2", status: "VERIFIED",
        kind: "RR_REACHED", rrLevel: 2, resultPips: 400, pipConventionId: "XAUUSD_PIP_0_1",
        evidenceRefs: ["runner:event:tp2"], occurredAtUtc: "2026-12-12T09:00:00.000Z",
      }],
    });

    assert.equal(replies.length, 2);
    assert.ok(replies.every((reply) => reply.reserved === true));
    assert.deepEqual(replies.map((reply) => reply.replyToMessageId).sort(), ["78123", "88001"]);
    assert.notEqual(replies[0].idempotencyKey, replies[1].idempotencyKey);
    assert.notEqual(replies[0].sourceEventId, replies[1].sourceEventId);
    const events = await ctx.db.prepare(
      "SELECT COUNT(*) AS total FROM signal_publication_events",
    ).first();
    assert.equal(events.total, 3);
  } finally { ctx.sqlite.close(); }
});

test("a destination must match its audience and every destination is used once", async () => {
  const ctx = setup();
  try {
    await assert.rejects(() => reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: [{ destinationKey: "VIP_FA", audience: "PUBLIC" }],
      events: [],
      textFor: () => "TP1",
    }), /result_reply_audience_mismatch/);
    await assert.rejects(() => reserveResultReplies({
      db: ctx.db,
      repository: ctx.repository,
      destinations: [
        { destinationKey: "VIP_FA", audience: "VIP" },
        { destinationKey: "VIP_FA", audience: "VIP" },
      ],
      events: [],
      textFor: () => "TP1",
    }), /invalid_result_reply_destinations/);
  } finally { ctx.sqlite.close(); }
});

test("the update event ID carries the recorded target level", () => {
  assert.equal(
    signalResultUpdateSourceEventId("NEXORA-SIGNAL-9", tp1, "PUBLIC_FA"),
    "NEXORA-SIGNAL-9:RESULT:v1:PUBLIC_FA:RR_REACHED:TP1",
  );
  assert.equal(
    signalResultUpdateSourceEventId("NEXORA-SIGNAL-9", { kind: "RISK_FREE" }, "VIP_FA"),
    "NEXORA-SIGNAL-9:RESULT:v1:VIP_FA:RISK_FREE",
  );
  assert.notEqual(
    signalResultUpdateSourceEventId("NEXORA-SIGNAL-9", tp1, "PUBLIC_FA"),
    signalResultUpdateSourceEventId("NEXORA-SIGNAL-9", tp1, "VIP_FA"),
  );
  assert.throws(() => signalResultUpdateSourceEventId("x".repeat(190), tp1, "PUBLIC_FA"),
    /signal_result_update_event_id_too_long/);
});
