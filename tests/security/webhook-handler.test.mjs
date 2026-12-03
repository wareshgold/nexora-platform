import test from "node:test";
import assert from "node:assert/strict";
import { createTelegramWebhookHandler } from "../../src/security/webhook-handler.mjs";

function setup(overrides = {}) {
  const calls = [];
  const repo = {
    async claimUpdate(id) { calls.push(["claim", id]); return "lease-token"; },
    async markProcessed(id, token) { calls.push(["processed", id, token]); },
    async markFailed(id, code, token) { calls.push(["failed", id, code, token]); },
    ...overrides.repository,
  };
  const dispatch = overrides.dispatch ?? (async (update) => calls.push(["dispatch", update.update_id]));
  const handler = createTelegramWebhookHandler({
    secret: "test-secret",
    repository: repo,
    dispatch,
    maxBodyBytes: overrides.maxBodyBytes ?? 100,
  });
  const request = (body, opts = {}) => new Request("https://worker.test/telegram/webhook", {
    method: "POST",
    headers: {
      "content-type": opts.contentType ?? "application/json",
      "X-Telegram-Bot-Api-Secret-Token": opts.secret ?? "test-secret",
    },
    body,
  });
  return { calls, handler, request };
}

test("rejects unauthorized request before parsing or repository access", async () => {
  const { calls, handler } = setup();
  const req = new Request("https://worker.test/telegram/webhook", {
    method: "POST", headers: { "content-type": "application/json" }, body: "not-json",
  });
  const res = await handler(req);
  assert.equal(res.status, 401);
  assert.deepEqual(calls, []);
});

test("rejects wrong content type", async () => {
  const { handler, request, calls } = setup();
  const res = await handler(request("{}", { contentType: "text/plain" }));
  assert.equal(res.status, 415);
  assert.deepEqual(calls, []);
});

test("rejects malformed JSON and invalid update envelope", async () => {
  const { handler, request, calls } = setup();
  assert.equal((await handler(request("{"))).status, 400);
  assert.equal((await handler(request(JSON.stringify({ update_id: "4" })))).status, 400);
  assert.deepEqual(calls, []);
});

test("dispatches authenticated valid update and persists processed state", async () => {
  const { handler, request, calls } = setup();
  const res = await handler(request(JSON.stringify({ update_id: 42, message: {} })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["claim", 42], ["dispatch", 42], ["processed", 42, "lease-token"]]);
});

test("acknowledges duplicate update without dispatch", async () => {
  const { handler, request, calls } = setup({ repository: { async claimUpdate() { return false; } } });
  const res = await handler(request(JSON.stringify({ update_id: 43 })));
  assert.equal(res.status, 200);
  assert.deepEqual(calls, []);
  assert.equal((await res.json()).duplicate, true);
});

test("returns retryable failure and records dispatch failure", async () => {
  const { handler, request, calls } = setup({ dispatch: async () => { throw new Error("secret details"); } });
  const res = await handler(request(JSON.stringify({ update_id: 44 })));
  assert.equal(res.status, 503);
  assert.deepEqual(calls, [["claim", 44], ["failed", 44, "dispatch_failed", "lease-token"]]);
  assert.equal((await res.json()).error, "processing_failed");
});

test("rejects payload larger than configured limit", async () => {
  const { handler, request, calls } = setup({ maxBodyBytes: 10 });
  const res = await handler(request(JSON.stringify({ update_id: 123456 })));
  assert.equal(res.status, 413);
  assert.deepEqual(calls, []);
});

test("returns retryable response when atomic repository claim fails", async () => {
  const { handler, request, calls } = setup({ repository: { async claimUpdate() { throw new Error("db down"); } } });
  const res = await handler(request(JSON.stringify({ update_id: 45 })));
  assert.equal(res.status, 503);
  assert.deepEqual(calls, []);
});
