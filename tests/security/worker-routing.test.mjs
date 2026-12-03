import test from "node:test";
import assert from "node:assert/strict";
import { createNexoraWorker } from "../../src/worker/create-worker.mjs";

function setup({ secret = "webhook-secret", repository } = {}) {
  const calls = [];
  const repo = repository ?? {
    async claimUpdate(id) { calls.push(["claim", id]); return "lease"; },
    async markProcessed(id, token) { calls.push(["processed", id, token]); },
    async markFailed(id, code, token) { calls.push(["failed", id, code, token]); },
  };
  const worker = createNexoraWorker({
    repositoryFactory(db) {
      calls.push(["repository", db]);
      return repo;
    },
    async dispatchTelegramUpdate(update) {
      calls.push(["dispatch", update.update_id]);
    },
  });
  const env = { TELEGRAM_WEBHOOK_SECRET: secret, DB: { test: true } };
  return { calls, worker, env };
}

test("isolated Worker exposes only a minimal health response", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/health"), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { service: "nexora-isolated-worker", status: "ok" });
});

test("isolated Worker wires authenticated webhook into D1 repository and dispatcher", async () => {
  const { worker, env, calls } = setup();
  const request = new Request("https://isolated.example/telegram/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Telegram-Bot-Api-Secret-Token": "webhook-secret",
    },
    body: JSON.stringify({ update_id: 9001 }),
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [
    ["repository", env.DB],
    ["claim", 9001],
    ["dispatch", 9001],
    ["processed", 9001, "lease"],
  ]);
});

test("isolated Worker rejects unconfigured webhook without database access", async () => {
  const { worker, calls } = setup({ secret: "" });
  const response = await worker.fetch(new Request("https://isolated.example/telegram/webhook", { method: "POST" }), { DB: { test: true } });
  assert.equal(response.status, 503);
  assert.deepEqual(calls, []);
});

test("isolated Worker rejects missing D1 binding", async () => {
  const { worker } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/telegram/webhook", { method: "POST" }), { TELEGRAM_WEBHOOK_SECRET: "webhook-secret" });
  assert.equal(response.status, 503);
});

test("isolated Worker rejects bad webhook secret before dispatch", async () => {
  const { worker, env, calls } = setup();
  const request = new Request("https://isolated.example/telegram/webhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "not-json",
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 401);
  assert.equal(calls.some((call) => call[0] === "dispatch"), false);
  assert.equal(calls.some((call) => call[0] === "claim"), false);
});

test("isolated Worker does not expose unimplemented admin or arbitrary routes", async () => {
  const { worker, env } = setup();
  assert.equal((await worker.fetch(new Request("https://isolated.example/api/admin/users"), env)).status, 404);
  assert.equal((await worker.fetch(new Request("https://isolated.example/"), env)).status, 404);
});
