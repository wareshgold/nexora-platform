import test from "node:test";
import assert from "node:assert/strict";
import { verifyTelegramWebhookSecret } from "../../src/security/webhook-auth.mjs";

const makeRequest = (secret) => new Request("https://worker.example/telegram/webhook", {
  method: "POST",
  headers: secret === undefined ? {} : { "X-Telegram-Bot-Api-Secret-Token": secret },
  body: "{}",
});

test("accepts the exact configured Telegram secret", async () => {
  assert.equal(await verifyTelegramWebhookSecret(makeRequest("secret-value"), "secret-value"), true);
});

test("rejects a missing header", async () => {
  assert.equal(await verifyTelegramWebhookSecret(makeRequest(undefined), "secret-value"), false);
});

test("rejects an incorrect header", async () => {
  assert.equal(await verifyTelegramWebhookSecret(makeRequest("wrong"), "secret-value"), false);
});

test("rejects an unset or empty configured secret", async () => {
  assert.equal(await verifyTelegramWebhookSecret(makeRequest("secret-value"), undefined), false);
  assert.equal(await verifyTelegramWebhookSecret(makeRequest("secret-value"), ""), false);
});
