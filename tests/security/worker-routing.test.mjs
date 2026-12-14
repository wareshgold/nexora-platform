import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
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

test("Worker exposes gold history ingestion only when explicitly enabled and keeps Admin session/CSRF protection", async () => {
  const { sha256Hex } = await import("../../src/security/session-security.mjs");
  const sessionToken = "gold-reporting-session";
  const csrfToken = "gold-reporting-csrf";
  const calls = [];
  const authRepository = {
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-reporting", roles: ["owner"] };
    },
    async findActiveSession(hash) {
      calls.push(["session", hash]);
      return {
        principal_id: "owner-reporting",
        csrf_token_hash: await sha256Hex(csrfToken),
      };
    },
    async writeAuditEvent(event) { calls.push(["denied_audit", event.action]); },
  };
  const worker = createNexoraWorker({
    repositoryFactory: () => authRepository,
    async dispatchTelegramUpdate() {},
    async verifyAccessToken() { return { email: "owner@nexora.example" }; },
    enableGoldReportingIngest: true,
    goldReportingOptions: {
      evidenceRepositoryFactory: () => ({
        async ingestBatch(batch) {
          calls.push(["ingest", batch.status, batch.rows.length]);
          return { accepted: true, complete: true, inserted: 0, duplicates: 0, conflicts: 0, quarantined: 0 };
        },
      }),
      securityRepositoryFactory: () => ({
        async writeAuditEvent(event) { calls.push(["reporting_audit", event.action, event.outcome]); },
      }),
    },
  });
  const env = {
    DB: { isolated: true },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
  };
  const body = {
    status: "OK_EMPTY",
    complete: true,
    rows: [],
    quarantinedRows: [],
    account: {
      serverNamespace: "OtetGroup-MT5",
      accountFingerprint: "sha256:" + "a".repeat(64),
      currency: "USD",
    },
    symbol: { name: "XAUUSD.ecn" },
  };
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/mt5-history/ingest", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "X-CSRF-Token": csrfToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  }), env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.deepEqual(calls.map((item) => item[0]), ["admin", "session", "ingest", "reporting_audit"]);
});

test("Worker keeps gold history ingestion unavailable by default", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/mt5-history/ingest", {
    method: "POST",
  }), env);
  assert.equal(response.status, 404);
});


test("Worker keeps Runner event ingestion and signal query unavailable unless gold reporting is explicitly enabled", async () => {
  const { worker, env } = setup();
  const ingest = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-events/ingest", {
    method: "POST",
  }), env);
  const query = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-events/signal-query", {
    method: "POST",
  }), env);
  assert.equal(ingest.status, 404);
  assert.equal(query.status, 404);
});

test("Worker exposes Runner event ingestion only behind Admin session and CSRF when explicitly enabled", async () => {
  const { sha256Hex } = await import("../../src/security/session-security.mjs");
  const sessionToken = "runner-event-session";
  const csrfToken = "runner-event-csrf";
  const calls = [];
  const authRepository = {
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-runner", roles: ["owner"] };
    },
    async findActiveSession(hash) {
      assert.equal(hash, await sha256Hex(sessionToken));
      return { principal_id: "owner-runner", csrf_token_hash: await sha256Hex(csrfToken) };
    },
    async writeAuditEvent(event) { calls.push(["middleware_audit", event.action]); },
  };
  const worker = createNexoraWorker({
    repositoryFactory: () => authRepository,
    async dispatchTelegramUpdate() {},
    async verifyAccessToken() { return { email: "owner@nexora.example" }; },
    enableGoldReportingIngest: true,
    runnerLifecycleEventOptions: {
      evidenceRepositoryFactory: () => ({
        async ingestBatch(batch) {
          calls.push(["ingest", batch.status, batch.events.length]);
          return { accepted: true, complete: true, inserted: batch.events.length,
            duplicates: 0, conflicts: 0, quarantined: 0 };
        },
        async listBySignal(input) {
          calls.push(["query", input.signalId]);
          return { status: "NO_LINK", events: [] };
        },
      }),
      securityRepositoryFactory: () => ({
        async writeAuditEvent(event) { calls.push(["route_audit", event.action]); },
      }),
    },
  });
  const event = { event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn",
    order: 67511907, state: "PLACED", canonical: false };
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-events/ingest", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "X-CSRF-Token": csrfToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      account: { serverNamespace: "OtetGroup-MT5", accountFingerprint: "sha256:" + "a".repeat(64) },
      events: [event],
    }),
  }), {
    DB: { isolated: true },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  const queryResponse = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-events/signal-query", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "X-CSRF-Token": csrfToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      serverNamespace: "OtetGroup-MT5",
      accountFingerprint: "sha256:" + "a".repeat(64),
      signalId: "XAUUSD.ecn:1796649540:BUY",
    }),
  }), {
    DB: { isolated: true },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
  });
  assert.equal(queryResponse.status, 200);
  assert.equal((await queryResponse.json()).status, "NO_LINK");
  assert.deepEqual(calls.map((entry) => entry[0]),
    ["admin", "ingest", "route_audit", "admin", "query", "route_audit"]);
});


test("Worker keeps Telegram Outbox delivery unavailable unless explicitly enabled", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/deliver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "nexora-delivery-v1:" + "a".repeat(64) }),
  }), env);
  assert.equal(response.status, 404);
});

test("Worker exposes Telegram Outbox delivery only behind explicit opt-in and Admin authorization", async () => {
  const calls = [];
  const worker = createNexoraWorker({
    repositoryFactory: () => ({
      async writeAuditEvent(event) { calls.push(["audit", event.action, event.metadata.reason]); },
    }),
    async dispatchTelegramUpdate() {},
    enableTelegramOutboxDelivery: true,
    telegramOutboxDeliveryOptions: {
      async authorizeDelivery() { calls.push(["authorize"]); return true; },
      async fetchImpl() { calls.push(["telegram_send"]); throw new Error("must_not_send"); },
    },
  });
  const env = { DB: { isolated: true } };
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/deliver", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ idempotencyKey: "nexora-delivery-v1:" + "a".repeat(64) }),
  }), env);
  assert.equal(response.status, 401);
  assert.deepEqual(calls, [["audit", "admin.authorization_denied", "access_assertion_missing"]]);
});

test("Worker refuses Telegram Outbox opt-in without an independent publication authorizer", async () => {
  assert.throws(() => createNexoraWorker({
    async dispatchTelegramUpdate() {},
    enableTelegramOutboxDelivery: true,
  }), /telegram_outbox_publication_authorizer_required/);
});


test("Worker keeps publication preview and approval unavailable by default", async () => {
  const { worker, env } = setup();
  const key = "nexora-delivery-v1:" + "a".repeat(64);
  const preview = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + key), env);
  const approve = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }), env);
  assert.equal(preview.status, 404);
  assert.equal(approve.status, 404);
});

test("Worker exposes publication preview and approval only behind owner Access/session and CSRF", async () => {
  const { sha256Hex } = await import("../../src/security/session-security.mjs");
  const sessionToken = "publication-approval-session";
  const csrfToken = "publication-approval-csrf";
  const calls = [];
  const authRepository = {
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-publication", roles: ["owner"] };
    },
    async findActiveSession(hash) {
      assert.equal(hash, await sha256Hex(sessionToken));
      return { principal_id: "owner-publication", csrf_token_hash: await sha256Hex(csrfToken) };
    },
    async writeAuditEvent(event) { calls.push(["denied", event.metadata.reason]); },
  };
  const worker = createNexoraWorker({
    repositoryFactory: () => authRepository,
    async dispatchTelegramUpdate() {},
    async verifyAccessToken() { return { email: "owner@nexora.example" }; },
    enablePublicationApproval: true,
    publicationApprovalOptions: { now: () => "2026-12-09T10:00:00.000Z" },
  });
  const env = {
    DB: { prepare() { return { bind() { return this; }, async first() { return null; } }; } },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
  };
  const key = "nexora-delivery-v1:" + "a".repeat(64);
  const preview = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/candidate?idempotencyKey=" + key, {
    headers: {
      Cookie: "__Host-nexora-session=" + sessionToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
    },
  }), env);
  assert.equal(preview.status, 404);
  const csrfDenied = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "content-type": "application/json",
    },
    body: "{}",
  }), env);
  assert.equal(csrfDenied.status, 403);
  const csrfAccepted = await worker.fetch(new Request("https://isolated.example/admin/api/signals/outbox/authorize", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "X-CSRF-Token": csrfToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "content-type": "application/json",
    },
    body: "{}",
  }), env);
  assert.equal(csrfAccepted.status, 422);
  assert.equal(calls.filter((item) => item[0] === "denied").length, 1);
});


test("Worker keeps atomic Runner source ingestion unavailable by default", async () => {
  const { worker, env } = setup();
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-source/atomic-ingest", {
    method: "POST",
  }), env);
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false, error: "not_found" });
});

test("Worker mounts atomic Runner source ingestion only with its dedicated explicit opt-in", async () => {
  const worker = createNexoraWorker({
    async dispatchTelegramUpdate() {},
    repositoryFactory: () => ({
      async writeAuditEvent() {},
      async findActiveAdminByEmail() { return null; },
      async findActiveSession() { return null; },
    }),
    enableAtomicRunnerIngest: true,
  });
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-source/atomic-ingest", {
    method: "POST",
  }), {
    DB: { isolated: true },
  });
  // Mounted routes still pass through the existing Admin authorization middleware.
  assert.equal(response.status, 401);
  assert.deepEqual(await response.json(), { ok: false, error: "access_authentication_required" });
});


test("Worker atomic Runner ingestion completes the full Admin Access/session/CSRF path before durable receipt ACK", async () => {
  const { sha256Hex } = await import("../../src/security/session-security.mjs");
  const sessionToken = "atomic-runner-worker-session";
  const csrfToken = "atomic-runner-worker-csrf";
  const calls = [];
  const event = { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 12345 };
  const rawRecord = Buffer.from(JSON.stringify(event) + "\\n");
  const rawRecordSha256 = createHash("sha256").update(rawRecord).digest("hex");
  const envelope = {
    account: { serverNamespace: "CI", accountFingerprint: "sha256:" + "a".repeat(64) },
    relay: {
      protocolVersion: 1,
      batchId: "b".repeat(64),
      sourceIdentity: "synthetic-worker-source",
      framingMode: "JSONL",
      startOffset: 0,
      endOffset: rawRecord.length,
    },
    sourceRecords: [{
      byteStart: 0,
      byteEnd: rawRecord.length,
      rawRecordBase64: rawRecord.toString("base64"),
      rawRecordSha256,
      disposition: "ACCEPTED_PROJECTION",
      event,
    }],
  };
  const bodyBytes = Buffer.from(JSON.stringify(envelope));
  const payloadSha256 = createHash("sha256").update(bodyBytes).digest("hex");
  const receipt = {
    batchId: envelope.relay.batchId,
    payloadSha256,
    serverNamespace: envelope.account.serverNamespace,
    accountFingerprint: envelope.account.accountFingerprint,
    sourceIdentity: envelope.relay.sourceIdentity,
    framingMode: envelope.relay.framingMode,
    startOffset: 0,
    endOffset: rawRecord.length,
    sourceReceived: 1,
    sourceAccepted: 1,
    sourceQuarantined: 0,
    sourceRecordsInserted: 1,
    sourceRecordsDuplicated: 0,
    projectionsInserted: 1,
    projectionsDuplicated: 0,
    quarantinesInserted: 0,
    quarantinesDuplicated: 0,
    conflicts: 0,
  };
  const authRepository = {
    async findActiveAdminByEmail(email) {
      calls.push(["admin", email]);
      return { principalId: "owner-atomic-ingest", roles: ["owner"] };
    },
    async findActiveSession(hash) {
      assert.equal(hash, await sha256Hex(sessionToken));
      calls.push(["session"]);
      return {
        principal_id: "owner-atomic-ingest",
        csrf_token_hash: await sha256Hex(csrfToken),
      };
    },
    async writeAuditEvent(event) {
      calls.push(["middleware_audit", event.action, event.outcome]);
    },
  };
  const worker = createNexoraWorker({
    repositoryFactory: () => authRepository,
    async dispatchTelegramUpdate() {},
    async verifyAccessToken() { return { email: "owner@nexora.example" }; },
    enableAtomicRunnerIngest: true,
    atomicRunnerIngestOptions: {
      repositoryFactory: () => ({
        async ingest(input) {
          calls.push(["atomic_ingest", input.payloadSha256, input.sourceRecords.length]);
          return { state: "COMMITTED", complete: true, receipt };
        },
      }),
      securityRepositoryFactory: () => ({
        async writeAuditEvent(event) {
          calls.push(["route_audit", event.action, event.outcome]);
        },
      }),
    },
  });
  const env = {
    DB: { isolated: true },
    ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
    ACCESS_AUD: "audience-identifier",
    ADMIN_TRUSTED_ORIGIN: "https://admin.nexora.example",
  };
  const response = await worker.fetch(new Request("https://isolated.example/admin/api/reporting/runner-source/atomic-ingest", {
    method: "POST",
    headers: {
      Origin: "https://admin.nexora.example",
      Cookie: "__Host-nexora-session=" + sessionToken,
      "X-CSRF-Token": csrfToken,
      "Cf-Access-Jwt-Assertion": "valid-access-assertion",
      "X-NEXORA-Payload-SHA256": payloadSha256,
      "content-type": "application/json",
    },
    body: bodyBytes,
  }), env);

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.complete, true);
  assert.deepEqual(body.receipt, receipt);
  assert.deepEqual(calls.map((entry) => entry[0]), ["admin", "session", "atomic_ingest", "route_audit"]);
  assert.equal(calls[2][1], payloadSha256);
  assert.equal(calls[2][2], 1);
});
