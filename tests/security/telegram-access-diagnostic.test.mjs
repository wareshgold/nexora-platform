import test from "node:test";
import assert from "node:assert/strict";
import { createTelegramAccessDiagnosticHandler } from "../../src/diagnostics/telegram-access-handler.mjs";

const env = {
  TELEGRAM_BOT_TOKEN: "test-bot-token-never-return-this",
  NEXORA_DIAGNOSTIC_SECRET: "a-diagnostic-secret-with-at-least-32-characters",
  NEXORA_VIP_EN_CHAT_ID: "-1006020687950",
  NEXORA_VIP_FA_CHAT_ID: "-1005762786145",
};

function request({ method = "POST", path = "/diagnostics/telegram-access", secret = env.NEXORA_DIAGNOSTIC_SECRET } = {}) {
  return new Request(`https://diagnostics.test${path}`, {
    method,
    headers: secret ? { authorization: `Bearer ${secret}` } : {},
  });
}

function telegramResponse(result, status = 200) {
  return new Response(JSON.stringify({ ok: true, result }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeTelegramFetch({
  chatFailures = [],
  memberFailures = [],
  chatOverrides = {},
} = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const method = url.split("/").pop();
    const params = JSON.parse(init.body);
    calls.push({ method, params });

    if (method === "getMe") {
      return telegramResponse({ id: 12345, username: "NexoraTestBot" });
    }
    if (method === "getChat") {
      if (chatFailures.includes(params.chat_id)) {
        return new Response(JSON.stringify({ ok: false, error_code: 400, description: "chat unavailable" }), { status: 400 });
      }
      const expected = params.chat_id === env.NEXORA_VIP_EN_CHAT_ID
        ? { id: Number(env.NEXORA_VIP_EN_CHAT_ID), type: "channel", title: "English VIP" }
        : { id: Number(env.NEXORA_VIP_FA_CHAT_ID), type: "channel", title: "Persian VIP" };
      return telegramResponse({ ...expected, ...chatOverrides[params.chat_id] });
    }
    if (method === "getChatMember") {
      if (memberFailures.includes(params.chat_id)) {
        return new Response(JSON.stringify({ ok: false, error_code: 403, description: "not enough rights" }), { status: 403 });
      }
      return telegramResponse({ status: "administrator" });
    }
    throw new Error("unexpected Telegram method");
  };
  return { calls, fetchImpl };
}

test("rejects unauthorized requests before any Telegram API call", async () => {
  let calls = 0;
  const handler = createTelegramAccessDiagnosticHandler({
    fetchImpl: async () => { calls += 1; throw new Error("must not call Telegram"); },
  });
  const response = await handler(request({ secret: "wrong-secret" }), env);
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "unauthorized" });
  assert.equal(calls, 0);
});

test("rejects non-POST and wrong paths", async () => {
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl: async () => { throw new Error("unexpected"); } });
  assert.equal((await handler(request({ method: "GET" }), env)).status, 404);
  assert.equal((await handler(request({ path: "/" }), env)).status, 404);
});

test("rejects missing token, diagnostic secret, or invalid channel IDs", async () => {
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl: async () => { throw new Error("unexpected"); } });
  assert.equal((await handler(request(), { ...env, TELEGRAM_BOT_TOKEN: "" })).status, 503);
  assert.equal((await handler(request(), { ...env, NEXORA_DIAGNOSTIC_SECRET: "short" })).status, 401);
  assert.equal((await handler(request(), { ...env, NEXORA_VIP_FA_CHAT_ID: "not-a-channel-id" })).status, 503);
  assert.equal((await handler(request(), { ...env, NEXORA_VIP_FA_CHAT_ID: "-100999999999999999999999999999" })).status, 503);
});

test("checks exact bot identity, exact channel IDs, and channel membership using read-only methods", async () => {
  const { calls, fetchImpl } = fakeTelegramFetch();
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const response = await handler(request(), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.bot_auth, { ok: true, username: "NexoraTestBot" });
  assert.deepEqual(body.channels.map((item) => item.language), ["en", "fa"]);
  assert.ok(body.channels.every((item) => item.chat.ok && item.chat.type === "channel" && item.membership.is_admin));
  assert.deepEqual(calls.map((item) => item.method), [
    "getMe", "getChat", "getChatMember", "getChat", "getChatMember",
  ]);
  assert.ok(calls.every((item) => item.method !== "sendMessage"));
  assert.ok(calls.every((item) => !JSON.stringify(item).includes(env.TELEGRAM_BOT_TOKEN)));
  assert.ok(!JSON.stringify(body).includes(env.TELEGRAM_BOT_TOKEN));
});

test("does not check membership when getChat returns a different channel ID", async () => {
  const { calls, fetchImpl } = fakeTelegramFetch({
    chatOverrides: {
      [env.NEXORA_VIP_EN_CHAT_ID]: { id: -1001111111111 },
    },
  });
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const body = await (await handler(request(), env)).json();

  assert.deepEqual(body.channels[0].chat, { ok: false, kind: "chat_identity_mismatch" });
  assert.deepEqual(body.channels[0].membership, { ok: false, kind: "not_checked" });
  assert.equal(calls.filter((item) => item.method === "getChatMember").length, 1);
  assert.equal(body.channels[1].chat.ok, true);
});

test("does not check membership when getChat returns a non-channel chat type", async () => {
  const { calls, fetchImpl } = fakeTelegramFetch({
    chatOverrides: {
      [env.NEXORA_VIP_EN_CHAT_ID]: { type: "group" },
    },
  });
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const body = await (await handler(request(), env)).json();

  assert.deepEqual(body.channels[0].chat, { ok: false, kind: "unexpected_chat_type" });
  assert.deepEqual(body.channels[0].membership, { ok: false, kind: "not_checked" });
  assert.equal(calls.filter((item) => item.method === "getChatMember").length, 1);
  assert.equal(body.channels[1].chat.ok, true);
});

test("reports a channel lookup failure without preventing the other channel check", async () => {
  const { calls, fetchImpl } = fakeTelegramFetch({ chatFailures: [env.NEXORA_VIP_EN_CHAT_ID] });
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const response = await handler(request(), env);
  const body = await response.json();

  assert.equal(body.channels[0].chat.kind, "telegram_api_error");
  assert.equal(body.channels[0].chat.error_code, 400);
  assert.equal(body.channels[1].chat.ok, true);
  assert.equal(calls.filter((item) => item.method === "getChat").length, 2);
});

test("reports membership failure without exposing Telegram error descriptions", async () => {
  const { fetchImpl } = fakeTelegramFetch({ memberFailures: [env.NEXORA_VIP_FA_CHAT_ID] });
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const response = await handler(request(), env);
  const body = await response.json();

  assert.equal(body.channels[1].membership.kind, "telegram_api_error");
  assert.equal(body.channels[1].membership.error_code, 403);
  assert.equal(JSON.stringify(body).includes("not enough rights"), false);
});

test("sanitizes transport failures", async () => {
  const handler = createTelegramAccessDiagnosticHandler({
    fetchImpl: async () => { throw new Error("network error containing test-bot-token-never-return-this"); },
  });
  const response = await handler(request(), env);
  const body = await response.json();

  assert.equal(response.status, 502);
  assert.equal(body.bot_auth.kind, "transport_error");
  assert.equal(JSON.stringify(body).includes(env.TELEGRAM_BOT_TOKEN), false);
});

test("fails closed when Telegram returns malformed successful getMe or getChat envelopes", async () => {
  const handlerFor = (method, body) => createTelegramAccessDiagnosticHandler({
    fetchImpl: async (url) => {
      const calledMethod = url.split("/").pop();
      if (calledMethod !== method) throw new Error("unexpected Telegram method");
      return new Response(JSON.stringify(body), { status: 200 });
    },
  });
  const missingMe = await handlerFor("getMe", { ok: true })(
    request(), env,
  );
  assert.equal(missingMe.status, 200);
  assert.deepEqual((await missingMe.json()).bot_auth, {
    ok: false, kind: "invalid_telegram_response", http_status: 200,
  });

  const nullMe = await handlerFor("getMe", { ok: true, result: null })(
    request(), env,
  );
  assert.deepEqual((await nullMe.json()).bot_auth, {
    ok: false, kind: "invalid_telegram_response", http_status: 200,
  });

  const malformedChatHandler = createTelegramAccessDiagnosticHandler({
    fetchImpl: async (url) => {
      const method = url.split("/").pop();
      if (method === "getMe") return telegramResponse({ id: 12345, username: "NexoraTestBot" });
      if (method === "getChat") return new Response(JSON.stringify({ ok: true }), { status: 200 });
      throw new Error("membership must not be checked");
    },
  });
  const body = await (await malformedChatHandler(request(), env)).json();
  assert.equal(body.channels[0].chat.kind, "invalid_telegram_response");
  assert.equal(body.channels[1].chat.kind, "invalid_telegram_response");
});

test("fails closed when Telegram returns malformed successful getChatMember result", async () => {
  const handler = createTelegramAccessDiagnosticHandler({
    fetchImpl: async (url) => {
      const method = url.split("/").pop();
      if (method === "getMe") return telegramResponse({ id: 12345, username: "NexoraTestBot" });
      if (method === "getChat") {
        const chatId = url.includes("getChat") ? null : null;
        return telegramResponse({
          id: Number(env.NEXORA_VIP_EN_CHAT_ID), type: "channel", title: "Test channel",
        });
      }
      if (method === "getChatMember") return telegramResponse(null);
      throw new Error("unexpected Telegram method");
    },
  });
  const body = await (await handler(request(), env)).json();
  assert.equal(body.channels[0].membership.kind, "invalid_telegram_response");
  assert.equal(body.channels[1].membership.kind, "invalid_telegram_response");
});
