import test from "node:test";
import assert from "node:assert/strict";
import { createAdminAuthHandler } from "../../src/security/admin-auth-handler.mjs";
import { sha256Hex } from "../../src/security/session-security.mjs";

const ORIGIN = "https://admin.nexora.example";
const env = {
  ADMIN_TRUSTED_ORIGIN: ORIGIN,
  ADMIN_SESSION_TTL_SECONDS: "3600",
  ACCESS_TEAM_DOMAIN: "nexora.cloudflareaccess.com",
  ACCESS_AUD: "audience-identifier",
};

function makeRepository(admin = { principalId: "principal-owner", roles: ["owner"] }) {
  const sessions = new Map();
  const auditEvents = [];
  const loginAttempts = new Map();
  return {
    sessions,
    auditEvents,
    async consumeAdminLoginAttempt(keyHash, options) {
      const current = loginAttempts.get(keyHash) ?? 0;
      if (current >= options.maxAttempts) {
        return { allowed: false, attempts: current, retryAfterSeconds: options.blockSeconds };
      }
      loginAttempts.set(keyHash, current + 1);
      return { allowed: true, attempts: current + 1, retryAfterSeconds: 0 };
    },
    async writeAuditEvent(event) {
      auditEvents.push(structuredClone(event));
    },
    async findActiveAdminByEmail(email) {
      return email === "owner@nexora.example" ? admin : null;
    },
    async createSession(record) {
      sessions.set(record.sessionIdHash, {
        session_id_hash: record.sessionIdHash,
        csrf_token_hash: record.csrfTokenHash,
        principal_id: record.principalId,
        expires_at: record.expiresAt,
        revoked_at: null,
      });
    },
    async findActiveSession(hash) {
      const session = sessions.get(hash);
      if (!session || session.revoked_at || Date.parse(session.expires_at) <= Date.now()) return null;
      return session;
    },
    async revokeSession(hash) {
      const session = sessions.get(hash);
      if (!session || session.revoked_at) return false;
      session.revoked_at = new Date().toISOString();
      return true;
    },
  };
}

function request(path, { method = "GET", cookie, csrf, origin = ORIGIN, access = true, ip = "203.0.113.10" } = {}) {
  const headers = { "CF-Connecting-IP": ip };
  if (origin !== null) headers.Origin = origin;
  if (cookie) headers.Cookie = cookie;
  if (csrf) headers["X-CSRF-Token"] = csrf;
  if (access) headers["Cf-Access-Jwt-Assertion"] = "test-access-jwt";
  return new Request("https://worker.example" + path, { method, headers });
}

function getCookies(response) {
  const values = response.headers.getSetCookie();
  return values.map((value) => value.split(";")[0]);
}

test("login requires exact Origin and a valid Access assertion", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
  });
  const badOrigin = await handler(request("/admin/auth/login", { method: "POST", origin: "https://evil.example" }), env);
  assert.equal(badOrigin.status, 403);
  const missingAccess = await handler(request("/admin/auth/login", { method: "POST", access: false }), env);
  assert.equal(missingAccess.status, 401);
  assert.equal(repository.sessions.size, 0);
});

test("login issues opaque HttpOnly session and readable CSRF cookie; me resolves roles", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
  });
  const login = await handler(request("/admin/auth/login", { method: "POST" }), env);
  assert.equal(login.status, 200);
  const body = await login.json();
  assert.equal(body.principalId, "principal-owner");
  assert.deepEqual(body.roles, ["owner"]);
  const cookies = getCookies(login);
  assert.equal(cookies.length, 2);
  const sessionCookie = cookies.find((value) => value.startsWith("__Host-nexora-session="));
  const csrfCookie = cookies.find((value) => value.startsWith("__Host-nexora-csrf="));
  assert.ok(sessionCookie);
  assert.ok(csrfCookie);
  assert.match(login.headers.getSetCookie().find((value) => value.startsWith("__Host-nexora-session=")), /HttpOnly/);
  assert.doesNotMatch(login.headers.getSetCookie().find((value) => value.startsWith("__Host-nexora-csrf=")), /HttpOnly/);

  const me = await handler(request("/admin/auth/me", { cookie: cookies.join("; "), origin: null }), env);
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json()).roles, ["owner"]);
  const token = sessionCookie.split("=")[1];
  assert.ok(repository.sessions.has(await sha256Hex(token)));
});

test("logout requires session-bound CSRF token and revokes the session", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
  });
  const login = await handler(request("/admin/auth/login", { method: "POST" }), env);
  const cookies = getCookies(login);
  const csrf = cookies.find((value) => value.startsWith("__Host-nexora-csrf=")).split("=")[1];
  const denied = await handler(request("/admin/auth/logout", { method: "POST", cookie: cookies.join("; ") }), env);
  assert.equal(denied.status, 403);
  const logout = await handler(request("/admin/auth/logout", {
    method: "POST", cookie: cookies.join("; "), csrf,
  }), env);
  assert.equal(logout.status, 200);
  assert.equal((await logout.json()).ok, true);
  assert.equal(logout.headers.getSetCookie().length, 2);
  const me = await handler(request("/admin/auth/me", { cookie: cookies.join("; ") }), env);
  assert.equal(me.status, 401);
});

test("Access identity must map to the same provisioned principal as the session", async () => {
  const repository = makeRepository();
  let email = "owner@nexora.example";
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email }),
  });
  const login = await handler(request("/admin/auth/login", { method: "POST" }), env);
  const cookies = getCookies(login);
  email = "other@nexora.example";
  const me = await handler(request("/admin/auth/me", { cookie: cookies.join("; ") }), env);
  assert.equal(me.status, 403);
});

test("unknown roles and paths are not granted an administrative session", async () => {
  const repository = makeRepository({ principalId: "principal-customer", roles: [] });
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
  });
  const denied = await handler(request("/admin/auth/login", { method: "POST" }), env);
  assert.equal(denied.status, 403);
  const missing = await handler(request("/admin/users"), env);
  assert.equal(missing.status, 404);
});


test("login is throttled after five attempts per Cloudflare client IP and emits a denial audit event", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => { throw new Error("invalid assertion"); },
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await handler(request("/admin/auth/login", { method: "POST" }), env);
    assert.equal(response.status, 401);
  }
  const limited = await handler(request("/admin/auth/login", { method: "POST" }), env);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("retry-after"), "900");
  assert.equal((await limited.json()).error, "rate_limited");
  assert.equal(repository.auditEvents.filter((event) => event.reason === "rate_limited").length, 0);
  assert.ok(repository.auditEvents.some((event) =>
    event.action === "admin.login_denied" && event.metadata.reason === "rate_limited"));
  assert.equal(repository.auditEvents.filter((event) => event.action === "admin.login_denied").length, 6);
  assert.equal(repository.sessions.size, 0);
});

test("login throttling is isolated by client IP and does not persist raw IP or Access identity", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => { throw new Error("invalid assertion"); },
  });
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await handler(request("/admin/auth/login", { method: "POST", ip: "203.0.113.10" }), env);
  }
  const otherIp = await handler(request("/admin/auth/login", { method: "POST", ip: "203.0.113.11" }), env);
  assert.equal(otherIp.status, 401);
  const serialized = JSON.stringify(repository.auditEvents);
  assert.doesNotMatch(serialized, /203\.0\.113\.10|owner@nexora\.example|test-access-jwt/);
});

test("successful login and logout write minimal audit events", async () => {
  const repository = makeRepository();
  const handler = createAdminAuthHandler({
    repository,
    verifyAccess: async () => ({ email: "owner@nexora.example" }),
  });
  const login = await handler(request("/admin/auth/login", { method: "POST" }), env);
  assert.equal(login.status, 200);
  assert.ok(repository.auditEvents.some((event) =>
    event.action === "admin.login" && event.outcome === "success"
      && event.actorPrincipalId === "principal-owner"));
  const cookies = getCookies(login);
  const csrf = cookies.find((value) => value.startsWith("__Host-nexora-csrf=")).split("=")[1];
  const logout = await handler(request("/admin/auth/logout", {
    method: "POST", cookie: cookies.join("; "), csrf,
  }), env);
  assert.equal(logout.status, 200);
  assert.ok(repository.auditEvents.some((event) =>
    event.action === "admin.logout" && event.outcome === "success"
      && event.actorPrincipalId === "principal-owner"));
});
