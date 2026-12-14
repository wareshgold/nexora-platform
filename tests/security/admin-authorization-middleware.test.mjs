import test from "node:test";
import assert from "node:assert/strict";
import { createAdminAuthorizationMiddleware } from "../../src/security/admin-authorization-middleware.mjs";
import { sha256Hex } from "../../src/security/session-security.mjs";

const ORIGIN = "https://admin.nexora.example";
const SESSION = "opaque-session-token";
const CSRF = "opaque-csrf-token";
const env = {
  ADMIN_TRUSTED_ORIGIN: ORIGIN,
  ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
  ACCESS_AUD: "audience-identifier",
};

async function setup({ roles = ["owner"], principalId = "principal-owner", sessionPrincipalId = principalId, auditFails = false } = {}) {
  const events = [];
  const sessionHash = await sha256Hex(SESSION);
  const csrfHash = await sha256Hex(CSRF);
  const repository = {
    async findActiveAdminByEmail(email) {
      assert.equal(email, "owner@nexora.example");
      return { principalId, roles };
    },
    async findActiveSession(hash) {
      assert.equal(hash, sessionHash);
      return {
        session_id_hash: hash,
        principal_id: sessionPrincipalId,
        csrf_token_hash: csrfHash,
        expires_at: "2026-12-03T09:00:00.000Z",
      };
    },
    async writeAuditEvent(event) {
      if (auditFails) throw new Error("audit unavailable");
      events.push(structuredClone(event));
    },
  };
  return { events, repository };
}

function makeRequest(path = "/admin/api/reports", { method = "GET", access = true, session = true, csrf = false, origin = ORIGIN } = {}) {
  const headers = {};
  if (access) headers["Cf-Access-Jwt-Assertion"] = "valid-access-assertion";
  if (session) headers.Cookie = "__Host-nexora-session=" + SESSION;
  if (csrf) headers["X-CSRF-Token"] = CSRF;
  if (origin !== null) headers.Origin = origin;
  return new Request("https://worker.example" + path, { method, headers });
}

test("Admin authorization is deny-by-default for unregistered routes", async () => {
  const { repository } = await setup();
  let verified = false;
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => { verified = true; return { email: "owner@nexora.example" }; },
    routes: {},
  });
  const response = await guard(makeRequest(), env);
  assert.equal(response.status, 404);
  assert.equal(verified, false);
});

test("registered route requires Access identity, matching active session and an allowed role", async () => {
  const { repository } = await setup();
  let handlerContext;
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read",
        roles: ["owner", "operations_admin"],
        handler: async (_request, _env, context) => {
          handlerContext = context;
          return new Response("allowed", { status: 200 });
        },
      },
    },
  });
  const response = await guard(makeRequest(), env);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "allowed");
  assert.equal(handlerContext.principalId, "principal-owner");
  assert.deepEqual(handlerContext.roles, ["owner"]);
  assert.equal(handlerContext.permission, "reports:read");
});

test("missing Access assertion and missing session are rejected and audited", async () => {
  const { repository, events } = await setup();
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read", roles: ["owner"],
        handler: async () => new Response("should not run"),
      },
    },
  });
  assert.equal((await guard(makeRequest("/admin/api/reports", { access: false }), env)).status, 401);
  assert.equal((await guard(makeRequest("/admin/api/reports", { session: false }), env)).status, 401);
  assert.deepEqual(events.map((event) => event.metadata.reason), ["access_assertion_missing", "session_missing"]);
});

test("session principal must match the currently authenticated Access principal", async () => {
  const { repository, events } = await setup({ sessionPrincipalId: "another-principal" });
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read", roles: ["owner"],
        handler: async () => new Response("should not run"),
      },
    },
  });
  const response = await guard(makeRequest(), env);
  assert.equal(response.status, 401);
  assert.equal(events[0].metadata.reason, "session_invalid_or_identity_mismatch");
});

test("role policy is enforced explicitly and denial is audited", async () => {
  const { repository, events } = await setup({ roles: ["support_agent"] });
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read", roles: ["owner", "operations_admin"],
        handler: async () => new Response("should not run"),
      },
    },
  });
  const response = await guard(makeRequest(), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "permission_denied");
  assert.equal(events[0].action, "admin.authorization_denied");
  assert.equal(events[0].resourceType, "admin_api");
  assert.equal(events[0].metadata.reason, "permission_denied");
});

test("state-changing Admin routes require exact Origin and session-bound CSRF", async () => {
  const { repository } = await setup();
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "POST /admin/api/reports": {
        permission: "reports:write", roles: ["owner"],
        handler: async () => new Response("changed", { status: 200 }),
      },
    },
  });
  assert.equal((await guard(makeRequest("/admin/api/reports", { method: "POST" }), env)).status, 403);
  assert.equal((await guard(makeRequest("/admin/api/reports", {
    method: "POST", csrf: true, origin: "https://evil.example",
  }), env)).status, 403);
  const allowed = await guard(makeRequest("/admin/api/reports", {
    method: "POST", csrf: true,
  }), env);
  assert.equal(allowed.status, 200);
});

test("authorization fails closed when denial audit persistence fails", async () => {
  const { repository } = await setup({ auditFails: true });
  const guard = createAdminAuthorizationMiddleware({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read", roles: ["owner"],
        handler: async () => new Response("should not run"),
      },
    },
  });
  const response = await guard(makeRequest("/admin/api/reports", { access: false }), env);
  assert.equal(response.status, 503);
});

test("invalid route policy definitions are rejected at construction", async () => {
  const { repository } = await setup();
  assert.throws(() => createAdminAuthorizationMiddleware({
    repository,
    routes: {
      "GET /admin/api/*": {
        permission: "reports:read", roles: ["owner"],
        handler: async () => new Response("unsafe"),
      },
    },
  }), /invalid_admin_route_policy/);
  assert.throws(() => createAdminAuthorizationMiddleware({
    repository,
    routes: {
      "GET /admin/api/reports": {
        permission: "reports:read", roles: [],
        handler: async () => new Response("unsafe"),
      },
    },
  }), /invalid_admin_route_policy/);
});
