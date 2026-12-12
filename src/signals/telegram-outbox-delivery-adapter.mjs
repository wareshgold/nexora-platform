import { D1SignalOutboxRepository } from "./d1-signal-outbox-repository.mjs";
import { classifyTelegramSendResponse } from "./telegram-send-response-evidence.mjs";

const DESTINATION_ENV = Object.freeze({
  PUBLIC_FA: "TELEGRAM_PUBLIC_FA_CHAT_ID",
  VIP_FA: "TELEGRAM_VIP_FA_CHAT_ID",
  PUBLIC_EN: "TELEGRAM_PUBLIC_EN_CHAT_ID",
  VIP_EN: "TELEGRAM_VIP_EN_CHAT_ID",
});
const EXPECTED_CHAT_TYPE = "channel";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function parseChatId(value) {
  if (typeof value !== "string" || !/^-?[1-9][0-9]*$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number < 0 ? number : null;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function normalizePayload(payloadJson) {
  let payload;
  try { payload = JSON.parse(payloadJson); }
  catch { throw fail("outbox_payload_invalid_json"); }
  if (!payload || typeof payload !== "object" || Array.isArray(payload) ||
      typeof payload.text !== "string" || payload.text.length < 1 || payload.text.length > 4096) {
    throw fail("outbox_payload_invalid");
  }
  const result = { text: payload.text };
  if (payload.parseMode !== undefined) {
    if (!["HTML", "Markdown", "MarkdownV2"].includes(payload.parseMode)) {
      throw fail("outbox_parse_mode_invalid");
    }
    result.parse_mode = payload.parseMode;
  }
  if (payload.replyToMessageId !== undefined) {
    const messageId = String(payload.replyToMessageId);
    if (!/^[1-9][0-9]{0,19}$/.test(messageId)) throw fail("outbox_reply_target_invalid");
    const chatId = String(payload.replyToChatId ?? "");
    if (!/^-?[1-9][0-9]{0,19}$/.test(chatId)) throw fail("outbox_reply_target_invalid");
    result.replyToMessageId = messageId;
    result.replyToChatId = chatId;
  } else if (payload.replyToChatId !== undefined) {
    throw fail("outbox_reply_target_invalid");
  }
  return result;
}

/** Build the exact Bot API body. Only whitelisted fields reach Telegram. */
function buildTelegramBody(chatId, payload) {
  const body = { chat_id: String(chatId), text: payload.text };
  if (payload.parse_mode !== undefined) body.parse_mode = payload.parse_mode;
  if (payload.replyToMessageId !== undefined) {
    // The update must stay a reply. If the original message is gone, Telegram
    // rejects the send instead of posting an orphan update.
    body.reply_parameters = Object.freeze({ message_id: Number(payload.replyToMessageId) });
  }
  return body;
}

async function loadDelivery(db, idempotencyKey) {
  const row = await db.prepare(
    `SELECT d.id,d.destination_key,d.status,d.idempotency_key,
            e.source_system,e.source_version,e.source_event_id,
            e.payload_json,e.payload_sha256
       FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.idempotency_key=?`,
  ).bind(idempotencyKey).first();
  if (!row) throw fail("outbox_delivery_not_found");
  return row;
}

/**
 * Executes exactly one authorized Outbox delivery attempt.
 *
 * No retry is performed here. Only the Outbox's existing explicit
 * rate-limit retry transition can make a later invocation claimable.
 * Transport ambiguity is persisted as UNKNOWN and is never resent blindly.
 */
export async function deliverTelegramOutboxItem(options) {
  if (!options?.db || typeof options.db.prepare !== "function" ||
      !options.repository || typeof options.repository.claimAuthorizedDelivery !== "function" ||
      typeof options.repository.markSent !== "function" ||
      typeof options.repository.markFailed !== "function" ||
      typeof options.repository.markUnknown !== "function" ||
      typeof options.repository.quarantineUnknown !== "function" ||
      typeof options.authorizeDelivery !== "function" ||
      typeof options.fetchImpl !== "function") {
    throw fail("telegram_outbox_adapter_dependencies_required");
  }

  const { db, repository } = options;
  const idempotencyKey = options.idempotencyKey;
  if (typeof idempotencyKey !== "string" || !/^nexora-delivery-v1:[a-f0-9]{64}$/.test(idempotencyKey)) {
    throw fail("invalid_idempotency_key");
  }
  const botToken = options.botToken;
  if (typeof botToken !== "string" || botToken.length < 20 || botToken.length > 256 ||
      !/^[A-Za-z0-9:_-]+$/.test(botToken)) {
    throw fail("telegram_bot_token_not_configured");
  }

  const delivery = await loadDelivery(db, idempotencyKey);
  if (!["RESERVED", "FAILED_RETRYABLE"].includes(delivery.status)) {
    return Object.freeze({ state: "NOT_CLAIMABLE", status: delivery.status });
  }
  const destinationEnv = DESTINATION_ENV[delivery.destination_key];
  const expectedChatId = parseChatId(options.destinationChatIds?.[delivery.destination_key]);
  if (!destinationEnv || expectedChatId === null) {
    throw fail("telegram_destination_not_configured");
  }

  const payloadDigest = await sha256Hex(delivery.payload_json);
  if (payloadDigest !== delivery.payload_sha256) throw fail("outbox_payload_digest_mismatch");
  const telegramPayload = normalizePayload(delivery.payload_json);
  if (telegramPayload.replyToChatId !== undefined &&
      telegramPayload.replyToChatId !== String(expectedChatId)) {
    throw fail("outbox_reply_chat_mismatch");
  }
  const authorized = await options.authorizeDelivery(Object.freeze({
    deliveryId: delivery.id,
    idempotencyKey,
    destinationKey: delivery.destination_key,
    sourceSystem: delivery.source_system,
    sourceVersion: delivery.source_version,
    sourceEventId: delivery.source_event_id,
    payloadSha256: delivery.payload_sha256,
    payload: Object.freeze({ ...telegramPayload }),
  }));
  if (authorized !== true) return Object.freeze({ state: "NOT_AUTHORIZED" });

  const lease = await repository.claimAuthorizedDelivery(idempotencyKey);
  if (!lease) return Object.freeze({ state: "NOT_CLAIMED" });

  const attemptContext = Object.freeze({
    attemptId: lease.attemptId,
    deliveryId: delivery.id,
    destinationKey: delivery.destination_key,
    expectedChatId,
    expectedChatType: EXPECTED_CHAT_TYPE,
    payloadSha256: delivery.payload_sha256,
  });

  let response;
  let responseText;
  try {
    response = await options.fetchImpl(
      `https://api.telegram.org/bot${botToken}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(buildTelegramBody(expectedChatId, telegramPayload)),
      },
    );
    responseText = await response.text();
  } catch {
    await repository.markUnknown(idempotencyKey, lease.leaseToken, "telegram_transport_ambiguous");
    return Object.freeze({ state: "UNKNOWN", reason: "TRANSPORT_OR_BODY_READ_FAILURE" });
  }

  let body;
  try { body = JSON.parse(responseText); }
  catch { body = null; }
  const classification = classifyTelegramSendResponse({
    httpStatus: response.status,
    bodyComplete: true,
    body: response.status === 200 ? body : (body?.ok === true ? null : body),
    attemptContext,
  });
  const responseSha256 = await sha256Hex(responseText);

  if (classification.outcome === "ACCEPTED") {
    const identity = classification.identity;
    try {
      await repository.markSent(
        idempotencyKey,
        lease.leaseToken,
        identity.messageId,
        String(identity.chatId),
        response.status,
        responseSha256,
      );
      return Object.freeze({ state: "SENT", attemptId: lease.attemptId, chatId: identity.chatId, messageId: identity.messageId });
    } catch {
      const reconciled = await repository.reconcileLateSuccess({
        idempotencyKey,
        attemptId: lease.attemptId,
        invocationId: lease.invocationId,
        telegramChatId: String(identity.chatId),
        telegramMessageId: String(identity.messageId),
        httpStatus: response.status,
        responseSha256,
      }).catch(() => false);
      return Object.freeze({
        state: reconciled ? "SENT_RECONCILED" : "ACCEPTED_UNRECORDED",
        attemptId: lease.attemptId,
        chatId: identity.chatId,
        messageId: identity.messageId,
      });
    }
  }

  if (classification.outcome === "DEFINITELY_REJECTED") {
    const errorCode = classification.reason === "FLOOD_CONTROL_REJECTION"
      ? "telegram_rate_limited"
      : "telegram_api_rejected";
    await repository.markFailed(idempotencyKey, lease.leaseToken, errorCode);
    return Object.freeze({ state: "REJECTED", reason: classification.reason });
  }

  if (classification.outcome === "QUARANTINED") {
    await repository.markUnknown(idempotencyKey, lease.leaseToken, "telegram_identity_mismatch");
    await repository.quarantineUnknown(idempotencyKey, "telegram_identity_mismatch");
    return Object.freeze({ state: "QUARANTINED", reason: classification.reason });
  }

  await repository.markUnknown(idempotencyKey, lease.leaseToken, "telegram_response_ambiguous");
  return Object.freeze({ state: "UNKNOWN", reason: classification.reason });
}

/** Admin route factory. It is not enabled by default in createNexoraWorker. */
export function createTelegramOutboxDeliveryAdminRoute(options = {}) {
  if (typeof options.authorizeDelivery !== "function") {
    throw new TypeError("telegram_outbox_publication_authorizer_required");
  }
  const repositoryFactory = options.repositoryFactory
    ?? ((db) => new D1SignalOutboxRepository(db));
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new TypeError("telegram_outbox_fetch_required");

  return Object.freeze({
    permission: "signals:delivery:execute",
    roles: Object.freeze(["owner"]),
    handler: async (request, env, context) => {
      if (!context || context.permission !== "signals:delivery:execute" ||
          !context.roles?.includes("owner")) {
        return new Response(JSON.stringify({ ok: false, error: "permission_denied" }), { status: 403 });
      }
      if (!env?.DB) return new Response(JSON.stringify({ ok: false, error: "database_not_configured" }), { status: 503 });
      if ((request.headers.get("content-type") ?? "").toLowerCase().split(";")[0] !== "application/json") {
        return new Response(JSON.stringify({ ok: false, error: "application_json_required" }), { status: 415 });
      }

      const declaredLength = Number(request.headers.get("content-length") ?? 0);
      if (Number.isFinite(declaredLength) && declaredLength > 512) {
        return new Response(JSON.stringify({ ok: false, error: "request_too_large" }), { status: 413 });
      }
      let rawBody;
      try { rawBody = await request.text(); }
      catch { return new Response(JSON.stringify({ ok: false, error: "request_body_unreadable" }), { status: 400 }); }
      if (new TextEncoder().encode(rawBody).byteLength > 512) {
        return new Response(JSON.stringify({ ok: false, error: "request_too_large" }), { status: 413 });
      }
      let input;
      try { input = JSON.parse(rawBody); }
      catch { return new Response(JSON.stringify({ ok: false, error: "invalid_json" }), { status: 400 }); }
      if (!input || typeof input !== "object" || Array.isArray(input) ||
          Object.keys(input).some((key) => key !== "idempotencyKey") ||
          typeof input.idempotencyKey !== "string") {
        return new Response(JSON.stringify({ ok: false, error: "invalid_delivery_request" }), { status: 422 });
      }

      try {
        const result = await deliverTelegramOutboxItem({
          db: env.DB,
          repository: repositoryFactory(env.DB),
          idempotencyKey: input.idempotencyKey,
          botToken: env.TELEGRAM_BOT_TOKEN,
          destinationChatIds: {
            PUBLIC_FA: env.TELEGRAM_PUBLIC_FA_CHAT_ID,
            VIP_FA: env.TELEGRAM_VIP_FA_CHAT_ID,
            PUBLIC_EN: env.TELEGRAM_PUBLIC_EN_CHAT_ID,
            VIP_EN: env.TELEGRAM_VIP_EN_CHAT_ID,
          },
          fetchImpl,
          authorizeDelivery: (deliveryContext) => options.authorizeDelivery(deliveryContext, context, env.DB),
        });
        const status = ["SENT", "SENT_RECONCILED"].includes(result.state) ? 200
          : result.state === "NOT_AUTHORIZED" ? 403
          : result.state === "NOT_CLAIMABLE" || result.state === "NOT_CLAIMED" ? 409
          : result.state === "REJECTED" ? 422
          : result.state === "QUARANTINED" ? 409
          : result.state === "UNKNOWN" || result.state === "ACCEPTED_UNRECORDED" ? 202 : 200;
        return new Response(JSON.stringify({ ok: status === 200, ...result }), {
          status,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      } catch (error) {
        const code = typeof error?.code === "string" ? error.code : "telegram_delivery_unavailable";
        const status = code === "outbox_delivery_not_found" ? 404
          : code === "invalid_idempotency_key" ? 422
          : code === "outbox_reply_target_invalid" || code === "outbox_reply_chat_mismatch" ? 422
          : 503;
        return new Response(JSON.stringify({ ok: false, error: code }), {
          status,
          headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
        });
      }
    },
  });
}

export function createTelegramOutboxDeliveryAdminRoutes(options = {}) {
  return Object.freeze({
    "POST /admin/api/signals/outbox/deliver": createTelegramOutboxDeliveryAdminRoute(options),
  });
}
