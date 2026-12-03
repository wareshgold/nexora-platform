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


test("isolated Worker wires the Admin Access/session routes through the injected repository", async () => {
  const calls = [];
  const repository = {
    async consumeAdminLoginAttempt() { return { allowed: true, attempts: 1, retryAfterSeconds: 0 }; },
    async writeAuditEvent() {},
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-1", roles: ["owner"] };
    },
    async createSession(record) { calls.push(["session", record.principalId]); },
    async findActiveSession() { return null; },
    async revokeSession() { return true; },
  };
  const worker = createNexoraWorker({
    repositoryFactory(db) {
      calls.push(["repository", db]);
      return repository;
    },
    async dispatchTelegramUpdate() {},
    async verifyAccessToken(token, config) {
      calls.push(["access", token, config.audience]);
      return { email: "owner@nexora.example" };
    },
  });
  const env = {
    DB: { isolated: true },
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
    ADMIN_SESSION_TTL_SECONDS: "3600",
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
  };
  const request = new Request("https://isolated.example/admin/auth/login", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      "CF-Connecting-IP": "203.0.113.20",
      "Cf-Access-Jwt-Assertion": "signed-access-token",
    },
  });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).principalId, "owner-1");
  assert.deepEqual(calls.map((entry) => entry[0]), ["repository", "access", "admin", "session"]);
});

test("isolated Worker does not expose unimplemented Admin API routes", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/admin/users"), env);
  assert.equal(response.status, 404);
});


test("Worker keeps Admin API closed without an explicit route policy", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reports"), env);
  assert.equal(response.status, 404);
});

test("Worker routes explicitly registered Admin APIs through the authorization middleware", async () => {
  const sessionToken = "worker-session-token";
  const { sha256Hex } = await import("../../src/security/session-security.mjs");
  const sessionHash = await sha256Hex(sessionToken);
  const calls = [];
  const repository = {
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-1", roles: ["owner"] };
    },
    async findActiveSession(hash) {
      calls.push(["session", hash]);
      assert.equal(hash, sessionHash);
      return {
        session_id_hash: hash,
        principal_id: "owner-1",
        csrf_token_hash: "f".repeat(64),
      };
    },
    async writeAuditEvent(event) { calls.push(["audit", event.action]); },
  };
  const worker = createNexoraWorker({
    repositoryFactory: () => repository,
    async dispatchTelegramUpdate() {},
    async verifyAccessToken() { return { email: "owner@nexora.example" }; },
    adminRoutes: {
      "GET /admin/api/reports": {
        permission: "reports:read",
        roles: ["owner"],
        handler: async (_request, _env, context) => {
          calls.push(["handler", context.permission, context.principalId]);
          return new Response(JSON.stringify({ ok: true }), {
            headers: { "content-type": "application/json" },
          });
        },
      },
    },
  });
  const env = {
    DB: { isolated: true },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
  };
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reports", {
    headers: {
      Cookie: "__Host-nexora-session=" + sessionToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
    },
  }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
  assert.deepEqual(calls.map((entry) => entry[0]), ["admin", "session", "handler"]);
});
