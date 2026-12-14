import { createSessionCredentials, sha256Hex, verifyCsrfRequest } from "./session-security.mjs";
import { getCloudflareAccessAssertion, verifyCloudflareAccessJwt } from "./cloudflare-access.mjs";

const SESSION_COOKIE = "__Host-nexora-session";
const CSRF_COOKIE = "__Host-nexora-csrf";
const LOGIN_RATE_LIMIT = Object.freeze({ windowSeconds: 900, maxAttempts: 5, blockSeconds: 900 });

const json = (body, status = 200, extraCookies = []) => {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "pragma": "no-cache",
  });
  for (const cookie of extraCookies) headers.append("Set-Cookie", cookie);
  return new Response(JSON.stringify(body), { status, headers });
};

function cookieValue(request, name) {
  const cookie = request.headers.get("Cookie") ?? "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function serializeCookie(name, value, options = {}) {
  const parts = [name + "=" + value, "Path=/", "Secure", "SameSite=Strict"];
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.maxAge !== undefined) parts.push("Max-Age=" + options.maxAge);
  return parts.join("; ");
}

function appendCookies(headers, cookies) {
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
}

function trustedOrigin(request, expectedOrigin) {
  if (typeof expectedOrigin !== "string" || expectedOrigin.length === 0) return false;
  let expected;
  try { expected = new URL(expectedOrigin).origin; } catch { return false; }
  return request.headers.get("Origin") === expected;
}

function validSessionTtl(value) {
  const ttl = Number(value);
  return Number.isSafeInteger(ttl) && ttl >= 300 && ttl <= 28_800 ? ttl : null;
}

async function resolveAccessIdentity(request, env, verifyAccess) {
  const assertion = getCloudflareAccessAssertion(request);
  if (!assertion) throw new Error("access_assertion_missing");
  return verifyAccess(assertion, {
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    audience: env.ACCESS_AUD,
  });
}

async function resolveSession(request, repository) {
  const token = cookieValue(request, SESSION_COOKIE);
  if (!token || token.length > 256) return null;
  const session = await repository.findActiveSession(await sha256Hex(token));
  return session ?? null;
}

function clearSessionCookies(headers) {
  appendCookies(headers, [
    serializeCookie(SESSION_COOKIE, "", { httpOnly: true, maxAge: 0 }),
    serializeCookie(CSRF_COOKIE, "", { maxAge: 0 }),
  ]);
}

/**
 * Admin authentication routes. Cloudflare Access proves the external identity;
 * NEXORA maps that identity to a provisioned principal and active role.
 */
export function createAdminAuthHandler(options) {
  if (!options?.repository) throw new TypeError("admin_auth_repository_required");
  const repository = options.repository;
  const verifyAccess = options.verifyAccess ?? ((token, config) => verifyCloudflareAccessJwt(token, config));

  async function writeAuthAudit(action, outcome, actorPrincipalId = null, reason = null) {
    await repository.writeAuditEvent({
      action,
      outcome,
      resourceType: "admin_auth",
      actorPrincipalId,
      correlationId: crypto.randomUUID(),
      metadata: reason ? { reason } : {},
    });
  }

  async function auditedDenial(reason, status, error, actorPrincipalId = null) {
    try {
      await writeAuthAudit("admin.login_denied", "denied", actorPrincipalId, reason);
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    return json({ ok: false, error }, status);
  }

  return async function handleAdminAuth(request, env) {
    const url = new URL(request.url);
    const route = request.method + " " + url.pathname;
    if (!["POST /admin/auth/login", "GET /admin/auth/me", "POST /admin/auth/logout"].includes(route)) {
      return json({ ok: false, error: "not_found" }, 404);
    }

    const expectedOrigin = env?.ADMIN_TRUSTED_ORIGIN;
    if (request.method !== "GET" && !trustedOrigin(request, expectedOrigin)) {
      if (route === "POST /admin/auth/login") {
        return auditedDenial("origin_rejected", 403, "origin_rejected");
      }
      try { await writeAuthAudit("admin.login_denied", "denied", null, "origin_rejected"); } catch {
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }
      return json({ ok: false, error: "origin_rejected" }, 403);
    }

    if (route === "POST /admin/auth/login") {
      const clientIp = request.headers.get("CF-Connecting-IP")?.trim();
      if (!clientIp || clientIp.length > 128) {
        try { await writeAuthAudit("admin.login_denied", "failure", null, "client_ip_unavailable"); } catch {}
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }
      let rateLimit;
      try {
        const keyHash = await sha256Hex("nexora-admin-login-ip:" + clientIp);
        rateLimit = await repository.consumeAdminLoginAttempt(keyHash, LOGIN_RATE_LIMIT);
      } catch {
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }
      if (!rateLimit.allowed) {
        try { await writeAuthAudit("admin.login_denied", "denied", null, "rate_limited"); } catch {
          return json({ ok: false, error: "temporarily_unavailable" }, 503);
        }
        return new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
          status: 429,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "retry-after": String(rateLimit.retryAfterSeconds),
          },
        });
      }
    }

    let identity;
    try {
      identity = await resolveAccessIdentity(request, env, verifyAccess);
    } catch {
      if (route === "POST /admin/auth/login") {
        return auditedDenial("access_authentication_failed", 401, "access_authentication_required");
      }
      return json({ ok: false, error: "access_authentication_required" }, 401);
    }

    let admin;
    try {
      admin = await repository.findActiveAdminByEmail(identity.email);
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    if (!admin || !Array.isArray(admin.roles) || admin.roles.length === 0) {
      if (route === "POST /admin/auth/login") {
        return auditedDenial("admin_not_authorized", 403, "admin_not_authorized");
      }
      return json({ ok: false, error: "admin_not_authorized" }, 403);
    }

    if (route === "POST /admin/auth/login") {
      const ttl = validSessionTtl(env.ADMIN_SESSION_TTL_SECONDS);
      if (!ttl) return json({ ok: false, error: "session_policy_not_configured" }, 503);

      const previousToken = cookieValue(request, SESSION_COOKIE);
      if (previousToken && previousToken.length <= 256) {
        try { await repository.revokeSession(await sha256Hex(previousToken)); } catch {
          return json({ ok: false, error: "temporarily_unavailable" }, 503);
        }
      }

      const credentials = await createSessionCredentials();
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      try {
        await repository.createSession({
          sessionIdHash: credentials.sessionIdHash,
          csrfTokenHash: credentials.csrfTokenHash,
          principalId: admin.principalId,
          expiresAt,
        });
      } catch {
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }

      try {
        await writeAuthAudit("admin.login", "success", admin.principalId);
      } catch {
        try { await repository.revokeSession(credentials.sessionIdHash); } catch {}
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }

      const cookies = [
        serializeCookie(SESSION_COOKIE, credentials.sessionToken, { httpOnly: true, maxAge: ttl }),
        serializeCookie(CSRF_COOKIE, credentials.csrfToken, { maxAge: ttl }),
      ];
      return json({ ok: true, principalId: admin.principalId, roles: admin.roles, expiresAt }, 200, cookies);
    }

    let session;
    try { session = await resolveSession(request, repository); } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    if (!session || session.principal_id !== admin.principalId) {
      return json({ ok: false, error: "session_invalid" }, 401);
    }

    if (route === "GET /admin/auth/me") {
      return json({ ok: true, principalId: admin.principalId, roles: admin.roles, expiresAt: session.expires_at });
    }

    const csrfValid = await verifyCsrfRequest(request, expectedOrigin, session.csrf_token_hash);
    if (!csrfValid) {
      try { await writeAuthAudit("admin.login_denied", "denied", admin.principalId, "csrf_rejected"); } catch {
        return json({ ok: false, error: "temporarily_unavailable" }, 503);
      }
      return json({ ok: false, error: "csrf_rejected" }, 403);
    }

    try {
      await repository.revokeSession(session.session_id_hash);
      await writeAuthAudit("admin.logout", "success", admin.principalId);
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    const cookies = [
      serializeCookie(SESSION_COOKIE, "", { httpOnly: true, maxAge: 0 }),
      serializeCookie(CSRF_COOKIE, "", { maxAge: 0 }),
    ];
    return json({ ok: true }, 200, cookies);
  };
}
