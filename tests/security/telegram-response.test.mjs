import test from "node:test";
import assert from "node:assert/strict";
import { callTelegramJson } from "../../src/security/telegram-response.mjs";

test("returns result only when HTTP and Telegram API both succeed", async () => {
  const result = await callTelegramJson(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 7 } }), { status: 200 }), "https://api.test/sendMessage", { text: "hi" });
  assert.deepEqual(result, { message_id: 7 });
});

test("rejects HTTP failure even if body claims success", async () => {
  await assert.rejects(() => callTelegramJson(async () => new Response(JSON.stringify({ ok: true }), { status: 502 }), "https://api.test/sendMessage", {}), /telegram_api_error:502/);
});

test("rejects Telegram application failure on HTTP 200", async () => {
  await assert.rejects(() => callTelegramJson(async () => new Response(JSON.stringify({ ok: false, description: "chat not found" }), { status: 200 }), "https://api.test/sendMessage", {}), /chat not found/);
});

test("rejects invalid provider JSON", async () => {
  await assert.rejects(() => callTelegramJson(async () => new Response("nope", { status: 200 }), "https://api.test/sendMessage", {}), /telegram_invalid_response/);
});
