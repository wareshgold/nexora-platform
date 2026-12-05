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

function fakeTelegramFetch({ chatFailures = [], memberFailures = [] } = {}) {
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
      return telegramResponse({
        id: Number(params.chat_id),
        type: "channel",
        title: params.chat_id === env.NEXORA_VIP_EN_CHAT_ID ? "English VIP" : "Persian VIP",
      });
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
});

test("checks bot identity and both channel memberships using read-only Telegram methods", async () => {
  const { calls, fetchImpl } = fakeTelegramFetch();
  const handler = createTelegramAccessDiagnosticHandler({ fetchImpl });
  const response = await handler(request(), env);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.deepEqual(body.bot_auth, { ok: true, username: "NexoraTestBot" });
  assert.deepEqual(body.channels.map((item) => item.language), ["en", "fa"]);
  assert.ok(body.channels.every((item) => item.chat.ok && item.membership.is_admin));
  assert.deepEqual(calls.map((item) => item.method), [
    "getMe", "getChat", "getChatMember", "getChat", "getChatMember",
  ]);
  assert.ok(calls.every((item) => item.method !== "sendMessage"));
  assert.ok(calls.every((item) => !JSON.stringify(item).includes(env.TELEGRAM_BOT_TOKEN)));
  assert.ok(!JSON.stringify(body).includes(env.TELEGRAM_BOT_TOKEN));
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
