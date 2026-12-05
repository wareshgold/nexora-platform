import { timingSafeEqualDigest } from "./diagnostic-auth.mjs";

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  },
});

function isTelegramChannelId(value) {
  return typeof value === "string" &&
    /^-100\\d{6,}$/.test(value) &&
    Number.isSafeInteger(Number(value));
}

async function telegramCall(fetchImpl, token, method, params = {}) {
  let response;
  try {
    response = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
    });
  } catch {
    return { ok: false, kind: "transport_error" };
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return { ok: false, kind: "invalid_telegram_response", http_status: response.status };
  }

  if (!response.ok || payload?.ok !== true) {
    return {
      ok: false,
      kind: "telegram_api_error",
      http_status: response.status,
      error_code: Number.isInteger(payload?.error_code) ? payload.error_code : null,
    };
  }

  if (!payload.result || typeof payload.result !== "object" || Array.isArray(payload.result)) {
    return { ok: false, kind: "invalid_telegram_response", http_status: response.status };
  }
  if (method === "getMe" && (!Number.isSafeInteger(payload.result.id) || payload.result.id <= 0)) {
    return { ok: false, kind: "invalid_telegram_response", http_status: response.status };
  }
  if (method === "getChatMember" && typeof payload.result.status !== "string") {
    return { ok: false, kind: "invalid_telegram_response", http_status: response.status };
  }

  return { ok: true, result: payload.result };
}

/**
 * Read-only Telegram access diagnostic for a separately deployed Worker.
 *
 * Required bindings:
 * - TELEGRAM_BOT_TOKEN: Secret for the bot being checked
 * - NEXORA_DIAGNOSTIC_SECRET: independent, high-entropy bearer Secret
 * - NEXORA_PUBLIC_FA_CHAT_ID / NEXORA_VIP_FA_CHAT_ID
 * - NEXORA_PUBLIC_EN_CHAT_ID / NEXORA_VIP_EN_CHAT_ID
 *
 * Every destination must be configured by its exact numeric Telegram channel ID.
 * This handler must not be mounted on the production assistant Worker.
 */
export function createTelegramAccessDiagnosticHandler({ fetchImpl = fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("fetch implementation required");

  return async function handle(request, env) {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/diagnostics/telegram-access") {
      return json({ ok: false, error: "not_found" }, 404);
    }

    const expectedSecret = env?.NEXORA_DIAGNOSTIC_SECRET;
    const suppliedHeader = request.headers.get("authorization") ?? "";
    const suppliedSecret = suppliedHeader.startsWith("Bearer ")
      ? suppliedHeader.slice(7)
      : "";

    if (typeof expectedSecret !== "string" || expectedSecret.length < 32
      || !(await timingSafeEqualDigest(suppliedSecret, expectedSecret))) {
      return json({ ok: false, error: "unauthorized" }, 401);
    }

    const token = env?.TELEGRAM_BOT_TOKEN;
    const destinations = [
      { key: "PUBLIC_FA", language: "fa", audience: "public", chatId: env?.NEXORA_PUBLIC_FA_CHAT_ID },
      { key: "VIP_FA", language: "fa", audience: "vip", chatId: env?.NEXORA_VIP_FA_CHAT_ID },
      { key: "PUBLIC_EN", language: "en", audience: "public", chatId: env?.NEXORA_PUBLIC_EN_CHAT_ID },
      { key: "VIP_EN", language: "en", audience: "vip", chatId: env?.NEXORA_VIP_EN_CHAT_ID },
    ];

    if (typeof token !== "string" || token.length === 0
      || destinations.some(({ chatId }) => !isTelegramChannelId(chatId))) {
      return json({ ok: false, error: "diagnostic_configuration_incomplete" }, 503);
    }

    const identity = await telegramCall(fetchImpl, token, "getMe");
    if (!identity.ok) {
      return json({
        ok: false,
        bot_auth: identity,
        destinations: [],
      }, identity.kind === "transport_error" ? 502 : 200);
    }

    const results = [];
    for (const destination of destinations) {
      const expectedChatId = Number(destination.chatId);
      const chat = await telegramCall(fetchImpl, token, "getChat", {
        chat_id: destination.chatId,
      });

      if (!chat.ok) {
        results.push({
          destination: destination.key,
          language: destination.language,
          audience: destination.audience,
          chat,
          membership: { ok: false, kind: "not_checked" },
        });
        continue;
      }

      // A successful getChat response is not enough: prove it describes the
      // exact configured destination and that the destination is a channel.
      if (chat.result.id !== expectedChatId) {
        results.push({
          destination: destination.key,
          language: destination.language,
          audience: destination.audience,
          chat: { ok: false, kind: "chat_identity_mismatch" },
          membership: { ok: false, kind: "not_checked" },
        });
        continue;
      }
      if (chat.result.type !== "channel") {
        results.push({
          destination: destination.key,
          language: destination.language,
          audience: destination.audience,
          chat: { ok: false, kind: "unexpected_chat_type" },
          membership: { ok: false, kind: "not_checked" },
        });
        continue;
      }

      const membership = await telegramCall(fetchImpl, token, "getChatMember", {
        chat_id: destination.chatId,
        user_id: identity.result.id,
      });

      const status = membership.ok ? membership.result.status : null;
      results.push({
        destination: destination.key,
        language: destination.language,
        audience: destination.audience,
        chat: {
          ok: true,
          type: chat.result.type,
          title: typeof chat.result.title === "string" ? chat.result.title : null,
        },
        membership: membership.ok
          ? { ok: true, status, is_admin: status === "administrator" || status === "creator" }
          : membership,
      });
    }

    return json({
      ok: true,
      bot_auth: {
        ok: true,
        username: typeof identity.result.username === "string" ? identity.result.username : null,
      },
      destinations: results,
    });
  };
}
