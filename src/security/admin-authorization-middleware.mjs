import { sha256Hex, verifyCsrfRequest } from "./session-security.mjs";
import { getCloudflareAccessAssertion, verifyCloudflareAccessJwt } from "./cloudflare-access.mjs";

const SESSION_COOKIE = "__Host-nexora-session";
const SAFE_METHODS = new Set(["GET", "HEAD"]);

const json = (body, status) => new Response(JSON.stringify(body), {
  status,
  headers: {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    pragma: "no-cache",
  },
});

function cookieValue(request, name) {
  const cookie = request.headers.get("Cookie") ?? "";
  for (const part of cookie.split(";")) {
    const index = part.indexOf("=");
    if (index >= 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

function normalizePolicies(routes) {
  if (!routes || typeof routes !== "object" || Array.isArray(routes)) {
    throw new TypeError("admin_route_policies_required");
  }
  const normalized = new Map();
  for (const [route, policy] of Object.entries(routes)) {
    const match = /^(GET|HEAD|POST|PUT|PATCH|DELETE) (\/admin\/api\/[A-Za-z0-9_./:-]+)$/.exec(route);
    if (!match || match[2].includes("..") || match[2].includes("//")) {
      throw new TypeError("invalid_admin_route_policy:" + route);
    }
    if (!policy || typeof policy.permission !== "string"
      || !/^[a-z][a-z0-9:_-]{2,95}$/.test(policy.permission)
      || !Array.isArray(policy.roles) || policy.roles.length === 0
      || policy.roles.some((role) => !["owner", "operations_admin", "support_agent", "billing_admin"].includes(role))
      || new Set(policy.roles).size !== policy.roles.length
      || typeof policy.handler !== "function") {
      throw new TypeError("invalid_admin_route_policy:" + route);
    }
    normalized.set(route, Object.freeze({
      permission: policy.permission,
      roles: Object.freeze([...policy.roles]),
      handler: policy.handler,
    }));
  }
  return normalized;
}

/**
 * Exact-route Admin authorization guard.
 *
 * The route registry is the authorization policy: every route must declare
 * its permission identifier, allowed existing roles, and handler. No wildcard
 * matching or implicit role inheritance is supported.
 */
export function createAdminAuthorizationMiddleware(options) {
  if (!options?.repository) throw new TypeError("admin_authorization_repository_required");
  const repository = options.repository;
  const routes = normalizePolicies(options.routes ?? {});
  const verifyAccess = options.verifyAccess
    ?? ((token, config) => verifyCloudflareAccessJwt(token, config));

  async function denied(reason, status, actorPrincipalId = null, error = "admin_access_denied") {
    try {
      await repository.writeAuditEvent({
        action: "admin.authorization_denied",
        outcome: "denied",
        resourceType: "admin_api",
        actorPrincipalId,
        correlationId: crypto.randomUUID(),
        metadata: { reason },
      });
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    return json({ ok: false, error }, status);
  }

  return async function authorizeAdminRequest(request, env) {
    const url = new URL(request.url);
    const route = request.method.toUpperCase() + " " + url.pathname;
    const policy = routes.get(route);
    if (!policy) return json({ ok: false, error: "not_found" }, 404);

    const assertion = getCloudflareAccessAssertion(request);
    if (!assertion) return denied("access_assertion_missing", 401, null, "access_authentication_required");

    let identity;
    try {
      identity = await verifyAccess(assertion, {
        teamDomain: env?.ACCESS_TEAM_DOMAIN,
        audience: env?.ACCESS_AUD,
      });
    } catch {
      return denied("access_assertion_invalid", 401, null, "access_authentication_required");
    }

    let admin;
    try {
      admin = await repository.findActiveAdminByEmail(identity.email);
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    if (!admin || !Array.isArray(admin.roles) || admin.roles.length === 0) {
      return denied("admin_identity_not_authorized", 403);
    }

    const token = cookieValue(request, SESSION_COOKIE);
    if (!token || token.length > 256) return denied("session_missing", 401, admin.principalId, "session_invalid");

    let session;
    try {
      session = await repository.findActiveSession(await sha256Hex(token));
    } catch {
      return json({ ok: false, error: "temporarily_unavailable" }, 503);
    }
    if (!session || session.principal_id !== admin.principalId) {
      return denied("session_invalid_or_identity_mismatch", 401, admin.principalId, "session_invalid");
    }

    const currentRoles = [...new Set(admin.roles)];
    if (!policy.roles.some((role) => currentRoles.includes(role))) {
      return denied("permission_denied", 403, admin.principalId, "permission_denied");
    }

    if (!SAFE_METHODS.has(request.method.toUpperCase())) {
      let csrfValid = false;
      try {
        csrfValid = await verifyCsrfRequest(request, env?.ADMIN_TRUSTED_ORIGIN, session.csrf_token_hash);
      } catch {
        csrfValid = false;
      }
      if (!csrfValid) return denied("csrf_or_origin_rejected", 403, admin.principalId, "csrf_rejected");
    }

    return policy.handler(request, env, Object.freeze({
      principalId: admin.principalId,
      roles: currentRoles,
      permission: policy.permission,
      correlationId: crypto.randomUUID(),
    }));
  };
}
