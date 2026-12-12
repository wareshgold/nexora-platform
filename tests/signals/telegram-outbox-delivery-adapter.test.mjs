import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { D1SignalOutboxRepository } from "../../src/signals/d1-signal-outbox-repository.mjs";
import { createD1PublicationAuthorizationGuard, D1PublicationAuthorizationRepository } from "../../src/signals/d1-publication-authorization-repository.mjs";
import { createTelegramOutboxDeliveryAdminRoute, deliverTelegramOutboxItem } from "../../src/signals/telegram-outbox-delivery-adapter.mjs";
import { reserveSignalResultUpdate } from "../../src/signals/signal-result-followup.mjs";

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
  const repository = new D1SignalOutboxRepository(db, {
    now: () => "2026-12-09T09:00:00.000Z",
    newId: () => "adapter-test-" + (++id),
    leaseMs: 30_000,
    retryDelayMs: 60_000,
    maxAttempts: 2,
  });
  return { sqlite, db, repository };
}

async function reserve(repository, eventId = "adapter-event-1") {
  const result = await repository.reserveSignal({
    sourceSystem: "NEXORA_SYNTHETIC_TEST",
    sourceVersion: "adapter-test-v1",
    sourceEventId: eventId,
    payload: { text: "Synthetic delivery test", parseMode: "HTML" },
  }, ["PUBLIC_FA"]);
  return result.deliveries[0].idempotency_key;
}

async function reserveWithPayload(repository, payload, eventId = "adapter-event-1") {
  const result = await repository.reserveSignal({
    sourceSystem: "NEXORA_SYNTHETIC_TEST",
    sourceVersion: "adapter-test-v1",
    sourceEventId: eventId,
    payload,
  }, ["PUBLIC_FA"]);
  return result.deliveries[0].idempotency_key;
}

function evidenceFor(context) {
  return JSON.stringify({
    schema: "nexora-publication-approval-evidence-v1",
    operatorConfirmed: true,
    confirmationPhrase: "APPROVE EXACT PUBLICATION",
    reason: "Synthetic adapter approval",
    approvedAtUtc: "2026-12-09T09:00:00.000Z",
    candidate: {
      deliveryId: context.deliveryId,
      idempotencyKey: context.idempotencyKey,
      destinationKey: context.destinationKey,
      sourceSystem: context.sourceSystem,
      sourceVersion: context.sourceVersion,
      sourceEventId: context.sourceEventId,
      payloadSha256: context.payloadSha256,
    },
  });
}
const evidenceDigest = (json) => createHash("sha256").update(json).digest("hex");

function acceptedResponse(chatId = -1001234567890, messageId = 78123) {
  return new Response(JSON.stringify({
    ok: true,
    result: {
      message_id: messageId,
      date: 1796803200,
      chat: { id: chatId, type: "channel" },
    },
  }), { status: 200 });
}

const common = (db, repository, idempotencyKey, fetchImpl, authorizeDelivery = null) => ({
  db,
  repository,
  idempotencyKey,
  botToken: "123456789:synthetic_test_token_value",
  destinationChatIds: { PUBLIC_FA: "-1001234567890" },
  fetchImpl,
  authorizeDelivery: authorizeDelivery ?? (async (context) => {
    const authorization = new D1PublicationAuthorizationRepository(db, {
      now: () => "2026-12-09T09:00:00.000Z",
      newId: (() => { let id = 0; return () => "adapter-auth-" + (++id); })(),
    });
    await authorization.createAuthorization({
      ...context,
      authorizedByPrincipalId: "owner-principal-001",
      approvalEvidenceJson: evidenceFor(context),
      approvalEvidenceSha256: evidenceDigest(evidenceFor(context)),
      expiresAtUtc: "2026-12-09T10:00:00.000Z",
    });
    return authorization.reserveForDelivery(context, "owner-principal-001");
  }),
});

test("authorized delivery sends once and records exact Telegram identity and response digest", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    let calls = 0;
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async (url, init) => {
        calls += 1;
        assert.match(String(url), /\/sendMessage$/);
        assert.equal(init.method, "POST");
        const payload = JSON.parse(init.body);
        assert.deepEqual(payload, {
          chat_id: "-1001234567890",
          text: "Synthetic delivery test",
          parse_mode: "HTML",
        });
        return acceptedResponse();
      },
    ));
    assert.equal(calls, 1);
    assert.equal(result.state, "SENT");
    const delivery = await ctx.db.prepare(
      "SELECT status,telegram_chat_id,telegram_message_id,response_http_status,response_sha256 FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(delivery.status, "SENT");
    assert.equal(delivery.telegram_chat_id, "-1001234567890");
    assert.equal(delivery.telegram_message_id, "78123");
    assert.equal(delivery.response_http_status, 200);
    assert.match(delivery.response_sha256, /^[a-f0-9]{64}$/);
    const attempt = await ctx.db.prepare(
      "SELECT outcome,telegram_message_id FROM signal_publication_attempts WHERE delivery_id=(SELECT id FROM signal_publication_deliveries WHERE idempotency_key=?)",
    ).bind(key).first();
    assert.equal(attempt.outcome, "ACCEPTED");
    assert.equal(attempt.telegram_message_id, "78123");
  } finally { ctx.sqlite.close(); }
});

test("publication authorizer denial occurs before claim and network access", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    let calls = 0;
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => { calls += 1; return acceptedResponse(); },
      async () => false,
    ));
    assert.deepEqual(result, { state: "NOT_AUTHORIZED" });
    assert.equal(calls, 0);
    const row = await ctx.db.prepare(
      "SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "RESERVED");
    assert.equal(row.attempts, 0);
  } finally { ctx.sqlite.close(); }
});

test("explicit Telegram flood-control rejection is the only retryable send outcome", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => new Response(JSON.stringify({
        ok: false,
        error_code: 429,
        description: "Too Many Requests",
        parameters: { retry_after: 5 },
      }), { status: 429 }),
    ));
    assert.equal(result.state, "REJECTED");
    assert.equal(result.reason, "FLOOD_CONTROL_REJECTION");
    const row = await ctx.db.prepare(
      "SELECT status,next_retry_at FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "FAILED_RETRYABLE");
    assert.ok(row.next_retry_at);
  } finally { ctx.sqlite.close(); }
});

test("transport failure becomes UNKNOWN and is not retried", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => { throw new Error("synthetic socket reset"); },
    ));
    assert.equal(result.state, "UNKNOWN");
    const row = await ctx.db.prepare(
      "SELECT status,next_retry_at FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "UNKNOWN");
    assert.equal(row.next_retry_at, null);
    assert.equal(await ctx.repository.claimDelivery(key), null);
  } finally { ctx.sqlite.close(); }
});

test("accepted response for a different chat is quarantined and never marked SENT", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => acceptedResponse(-1009999999999, 78124),
    ));
    assert.equal(result.state, "QUARANTINED");
    const row = await ctx.db.prepare(
      "SELECT status,telegram_message_id FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "QUARANTINED");
    assert.equal(row.telegram_message_id, null);
  } finally { ctx.sqlite.close(); }
});

test("malformed or non-200 success envelope is treated as ambiguous", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => new Response(JSON.stringify({
        ok: true,
        result: { message_id: 78125, date: 1796803200, chat: { id: -1001234567890, type: "channel" } },
      }), { status: 201 }),
    ));
    assert.equal(result.state, "UNKNOWN");
    const row = await ctx.db.prepare(
      "SELECT status FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "UNKNOWN");
  } finally { ctx.sqlite.close(); }
});

test("a delivery already claimed by another invocation is not sent again", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    assert.ok(await ctx.repository.claimDelivery(key));
    let calls = 0;
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => { calls += 1; return acceptedResponse(); },
    ));
    assert.deepEqual(result, { state: "NOT_CLAIMABLE", status: "SENDING" });
    assert.equal(calls, 0);
  } finally { ctx.sqlite.close(); }
});


test("Admin route passes the authenticated principal and D1 binding to the publication authorizer", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const observed = [];
    const route = createTelegramOutboxDeliveryAdminRoute({
      repositoryFactory: () => ctx.repository,
      authorizeDelivery: async (delivery, adminContext, db) => {
        observed.push({ delivery, adminContext, db });
        return false;
      },
      fetchImpl: async () => { throw new Error("must_not_send"); },
    });
    const response = await route.handler(new Request("https://isolated.example/admin/api/signals/outbox/deliver", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotencyKey: key }),
    }), { DB: ctx.db, TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value", TELEGRAM_PUBLIC_FA_CHAT_ID: "-1001234567890" }, {
      permission: "signals:delivery:execute",
      roles: ["owner"],
      principalId: "owner-principal-001",
    });
    assert.equal(response.status, 403);
    assert.equal(observed.length, 1);
    assert.equal(observed[0].adminContext.principalId, "owner-principal-001");
    assert.equal(observed[0].adminContext.roles.includes("owner"), true);
    assert.equal(observed[0].db, ctx.db);
  } finally { ctx.sqlite.close(); }
});


test("authorization revoked after reservation but before Outbox claim prevents network send", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    let calls = 0;
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, key,
      async () => { calls += 1; return acceptedResponse(); },
      async (deliveryContext) => {
        const authorization = new D1PublicationAuthorizationRepository(ctx.db, {
          now: () => "2026-12-09T09:00:00.000Z",
          newId: () => "revocation-race-authorization",
        });
        const created = await authorization.createAuthorization({
          ...deliveryContext,
          authorizedByPrincipalId: "owner-principal-001",
          approvalEvidenceJson: evidenceFor(deliveryContext),
          approvalEvidenceSha256: evidenceDigest(evidenceFor(deliveryContext)),
          expiresAtUtc: "2026-12-09T10:00:00.000Z",
        });
        assert.equal(await authorization.reserveForDelivery(deliveryContext, "owner-principal-001"), true);
        assert.equal(await authorization.revokeAuthorization({
          authorizationId: created.authorizationId,
          revokedByPrincipalId: "owner-principal-001",
          reason: "revoked_before_atomic_claim",
        }), true);
        return true;
      },
    ));
    assert.equal(result.state, "NOT_CLAIMED");
    assert.equal(calls, 0);
    const row = await ctx.db.prepare(
      "SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "RESERVED");
    assert.equal(row.attempts, 0);
  } finally { ctx.sqlite.close(); }
});


test("a result update is sent as a reply to the original signal message and never edits it", async () => {
  const ctx = setup();
  try {
    const originalKey = await reserve(ctx.repository, "adapter-signal-1");
    const lease = await ctx.repository.claimDelivery(originalKey);
    await ctx.repository.markSent(originalKey, lease.leaseToken, "78123", "-1001234567890", 200, "b".repeat(64));
    const original = await ctx.db.prepare(
      "SELECT signal_id FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(originalKey).first();

    const update = await reserveSignalResultUpdate({
      db: ctx.db,
      repository: ctx.repository,
      originalSignalId: original.signal_id,
      destinationKey: "PUBLIC_FA",
      outcome: {
        kind: "RR_REACHED",
        highestRrReached: 2,
        resultPips: 400,
        pipConventionId: "XAUUSD_PIP_0_1",
        evidenceRefs: ["runner:event:tp2"],
      },
      text: "XAUUSD BUY - TP2 reached",
    });
    assert.equal(update.reserved, true);
    assert.notEqual(update.idempotencyKey, originalKey);

    let calls = 0;
    const result = await deliverTelegramOutboxItem(common(
      ctx.db, ctx.repository, update.idempotencyKey,
      async (url, init) => {
        calls += 1;
        assert.match(String(url), /\/sendMessage$/);
        assert.doesNotMatch(String(url), /editMessage/);
        assert.deepEqual(JSON.parse(init.body), {
          chat_id: "-1001234567890",
          text: "XAUUSD BUY - TP2 reached",
          reply_parameters: { message_id: 78123 },
        });
        return acceptedResponse(-1001234567890, 90001);
      },
    ));
    assert.equal(calls, 1);
    assert.equal(result.state, "SENT");
    assert.equal(result.messageId, 90001);

    const originalRow = await ctx.db.prepare(
      "SELECT status,telegram_message_id,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(originalKey).first();
    assert.equal(originalRow.status, "SENT");
    assert.equal(originalRow.telegram_message_id, "78123");
    assert.equal(originalRow.attempts, 1);
  } finally { ctx.sqlite.close(); }
});

test("a reply target outside the destination chat is rejected before any send", async () => {
  const ctx = setup();
  try {
    const key = await reserveWithPayload(ctx.repository, {
      text: "Orphan update",
      replyToMessageId: "78123",
      replyToChatId: "-1009999999999",
    });
    let calls = 0;
    await assert.rejects(
      () => deliverTelegramOutboxItem(common(
        ctx.db, ctx.repository, key,
        async () => { calls += 1; return acceptedResponse(); },
      )),
      /outbox_reply_chat_mismatch/,
    );
    assert.equal(calls, 0);
    const row = await ctx.db.prepare(
      "SELECT status,attempts FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "RESERVED");
    assert.equal(row.attempts, 0);
  } finally { ctx.sqlite.close(); }
});

test("an invalid reply message ID is rejected before authorization", async () => {
  const ctx = setup();
  try {
    const key = await reserveWithPayload(ctx.repository, {
      text: "Bad update",
      replyToMessageId: "0",
      replyToChatId: "-1001234567890",
    });
    let calls = 0;
    await assert.rejects(
      () => deliverTelegramOutboxItem(common(
        ctx.db, ctx.repository, key,
        async () => { calls += 1; return acceptedResponse(); },
      )),
      /outbox_reply_target_invalid/,
    );
    assert.equal(calls, 0);
  } finally { ctx.sqlite.close(); }
});

test("isolated Admin route completes Outbox-to-mock-Telegram delivery using durable human-approval evidence", async () => {
  const ctx = setup();
  try {
    const key = await reserve(ctx.repository);
    const delivery = await ctx.db.prepare(
      `SELECT d.id AS deliveryId,d.idempotency_key AS idempotencyKey,
              d.destination_key AS destinationKey,e.source_system AS sourceSystem,
              e.source_version AS sourceVersion,e.source_event_id AS sourceEventId,
              e.payload_sha256 AS payloadSha256
         FROM signal_publication_deliveries d
         JOIN signal_publication_events e ON e.id=d.signal_id
        WHERE d.idempotency_key=?`,
    ).bind(key).first();
    const approvals = new D1PublicationAuthorizationRepository(ctx.db, {
      now: () => "2026-12-09T09:00:00.000Z",
      newId: () => "admin-route-approval-001",
    });
    await approvals.createAuthorization({
      ...delivery,
      authorizedByPrincipalId: "owner-principal-001",
      approvalEvidenceJson: evidenceFor(delivery),
      approvalEvidenceSha256: evidenceDigest(evidenceFor(delivery)),
      expiresAtUtc: "2026-12-09T10:00:00.000Z",
    });

    let sendCalls = 0;
    const route = createTelegramOutboxDeliveryAdminRoute({
      repositoryFactory: () => ctx.repository,
      authorizeDelivery: (deliveryContext, adminContext, db) =>
        createD1PublicationAuthorizationGuard({
          db,
          reservedByPrincipalId: adminContext.principalId,
          now: () => "2026-12-09T09:00:00.000Z",
        })(deliveryContext),
      fetchImpl: async () => { sendCalls += 1; return acceptedResponse(); },
    });
    const response = await route.handler(new Request("https://isolated.example/admin/api/signals/outbox/deliver", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotencyKey: key }),
    }), {
      DB: ctx.db,
      TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value",
      TELEGRAM_PUBLIC_FA_CHAT_ID: "-1001234567890",
    }, {
      permission: "signals:delivery:execute",
      roles: ["owner"],
      principalId: "owner-principal-001",
    });

    assert.equal(response.status, 200);
    assert.equal(sendCalls, 1);
    const body = await response.json();
    assert.equal(body.state, "SENT");
    const row = await ctx.db.prepare(
      "SELECT status,telegram_chat_id,telegram_message_id FROM signal_publication_deliveries WHERE idempotency_key=?",
    ).bind(key).first();
    assert.equal(row.status, "SENT");
    assert.equal(row.telegram_chat_id, "-1001234567890");
    assert.equal(row.telegram_message_id, "78123");
  } finally { ctx.sqlite.close(); }
});
