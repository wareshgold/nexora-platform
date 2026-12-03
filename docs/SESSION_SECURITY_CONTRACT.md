# NEXORA Admin Session Security Contract

**Status:** Design contract; no login/session implementation is active  
**Applies to:** Future isolated Admin API only  
**Current production Worker:** Unchanged

## 1. Identity and credential handling

- Do not use a shared hard-coded username/password pair as the long-term administrator identity model.
- Provision Owner out-of-band; no public registration or shared `/promote` code.
- Store password verifiers using a modern password-hashing scheme if local passwords are retained; never store plaintext passwords.
- Prefer an established identity provider if it fits cost and operational constraints.
- Apply per-account and per-source login throttling with progressive backoff and security audit events.
- Use generic login failure responses to avoid account enumeration.

## 2. Session model

- Rotate session identifier after successful authentication and privilege changes.
- Use opaque, cryptographically random session IDs; store only a hash of the ID server-side.
- Session records should include principal, created/last-seen/expiry timestamps, revocation timestamp, authentication strength, and optional device/session metadata minimized for privacy.
- Revoke sessions on logout, password/role change, account suspension, suspected compromise, and Owner-requested revocation.
- Keep lifetime short and configurable; sensitive operations require recent step-up authentication.
- Cookie attributes: `HttpOnly`, `Secure`, `SameSite=Lax` or stricter where compatible, narrow `Path`, no broad `Domain` unless required.
- Do not put roles, customer IDs, or sensitive data in a client-readable cookie.

## 3. CSRF and Origin controls

For cookie-authenticated state-changing routes:

- Require a server-validated CSRF token bound to the session.
- Require an `Origin` header matching the exact trusted application origin.
- Reject absent, malformed, `null`, or untrusted Origin values.
- Do not treat SameSite cookies as a complete CSRF defense.
- Keep machine-to-machine API routes separate; they must use scoped service authentication and must not bypass browser protections on shared routes.

The helper `hasAllowedOrigin` implements only a strict Origin comparison primitive. It is not a CSRF token system and is not wired to any route yet.

## 4. Authorization and step-up

- Authenticate first, then load the principal and active role grants from server-side storage.
- Apply explicit permission and resource-scope checks on every request.
- Role grants, Owner recovery, bulk broadcasts, data exports, secret operations, and release approvals require step-up authentication and an audit event.
- Human Owner approval is distinct from CI deployment authority. Only the deployment service principal receives `production:deploy`.
- Support and Billing roles must not inherit Operations or Owner privileges.

## 5. Required tests

- Missing, invalid, expired, revoked, and tampered session.
- Session ID rotates on login and privilege changes.
- Logout invalidates the server-side session.
- CSRF token missing, invalid, or bound to another session.
- Missing, malformed, null, untrusted, and allowlisted Origin values.
- Login rate limit and backoff.
- Role changes revoke or re-evaluate existing sessions.
- Step-up authentication required for each sensitive action.
- No role escalation through profile patch or user-controlled request fields.

No credentials, sessions, secrets, or production authentication settings have been changed.

## 6. Implemented isolated primitives (not route integration)

The feature branch now includes:

- `createSessionCredentials()`: creates independent opaque session and CSRF tokens and returns only SHA-256 hashes for persistence.
- `D1SecurityRepository.createSession/findActiveSession/revokeSession`: persists the session ID hash and CSRF token hash, looks up only non-revoked unexpired sessions, and supports revocation.
- `verifyCsrfRequest()`: requires a state-changing method, exact trusted Origin, and the session-bound `X-CSRF-Token`.
- Cookie attribute constants: HttpOnly, Secure, SameSite=Strict, Path=/.

These functions do not issue cookies or authenticate a login. Route middleware must validate the cookie token by hashing it and resolving the active session before using its CSRF hash. Password/IdP authentication, cookie issuance, logout endpoint, login throttling, step-up authentication, session rotation and privilege-change revocation remain unimplemented.


## 7. Hybrid Cloudflare Access + NEXORA Admin Authentication — isolated implementation

The feature branch now implements the first isolated route slice:

- \`src/security/cloudflare-access.mjs\` verifies the \`Cf-Access-Jwt-Assertion\` JWT using RS256, a \`kid\` selected from the Cloudflare Access JWKS endpoint, exact issuer, configured audience, expiry and not-before claims. The email claim is normalized only after signature verification.
- \`db/migrations/0002_admin_access_identity.sql\` adds a separate, revocable mapping from an Access email to a NEXORA principal. It does not create an administrator or grant a role.
- \`D1SecurityRepository.findActiveAdminByEmail()\` requires an active identity mapping, an active principal, and at least one active administrative role (\`owner\`, \`operations_admin\`, \`support_agent\`, or \`billing_admin\`). Customer and deployment-service roles are not accepted as human Admin roles.
- \`src/security/admin-auth-handler.mjs\` implements \`POST /admin/auth/login\`, \`GET /admin/auth/me\`, and \`POST /admin/auth/logout\`.
- Login requires the exact configured Origin, a cryptographically verified Access assertion, a provisioned active identity and role, and a configured session lifetime. A previous presented session is revoked before a new one is issued.
- The session cookie is opaque, \`__Host-\` prefixed, \`Secure\`, \`HttpOnly\`, \`SameSite=Strict\`, and \`Path=/\`. Only the session hash is stored in D1.
- The separate \`__Host-nexora-csrf\` cookie is \`Secure\`, \`SameSite=Strict\`, and readable by same-origin application code. State-changing requests must send its value in \`X-CSRF-Token\`; only the hash is stored in the session record. Exact Origin is required for state-changing auth routes.
- Every implemented Admin auth route re-verifies the Access assertion and requires the Access email to resolve to the same principal as the server-side session.
- \`src/worker/create-worker.mjs\` wires only the three explicit auth routes. Other Admin routes remain closed with 404.

### Required isolated Worker bindings

- \`ACCESS_TEAM_DOMAIN\`: team hostname only, for example \`<team>.cloudflareaccess.com\`; no scheme or path.
- \`ACCESS_AUD\`: the exact Access application audience tag.
- \`ADMIN_TRUSTED_ORIGIN\`: exact browser origin, including scheme and optional port, without a path.
- \`ADMIN_SESSION_TTL_SECONDS\`: integer from 300 through 28800.
- \`DB\`: isolated Cloudflare D1 binding containing migrations 0001 and 0002.

The Cloudflare Access application and its \`/admin/*\` policy must be configured separately in an isolated test environment. The Worker still verifies the signed JWT; trusting the header's presence is explicitly insufficient.

### Provisioning and remaining gaps

- No public admin registration or role-grant endpoint exists. The first principal, Owner role grant, and \`admin_access_identities\` row must be provisioned through a reviewed, out-of-band operation in the isolated D1 database.
- No Cloudflare Access application, production secret, Worker binding, production database, or active Worker has been configured or changed.
- This slice does not yet provide generic Admin API authorization middleware, permission checks for future Admin business routes, login rate limiting, audit-event integration, step-up authentication, session revocation on role changes, or Cloudflare D1 platform integration tests.
- The JWT verifier currently retrieves the JWKS endpoint for verification; production hardening still needs bounded key caching and key-rotation tests.
- Do not apply migration 0002 to any shared or production database without a separate reviewed change and explicit approval.

## 8. Admin login throttling and authentication audit

The isolated Admin login route now requires the Cloudflare Worker `CF-Connecting-IP` request header and applies a database-backed per-client-IP fixed window:

- Five login attempts are allowed per 15-minute window.
- The next attempt is blocked for 15 minutes; blocked requests receive HTTP 429 and a `Retry-After` header.
- The rate-limit key is SHA-256 hashed before persistence. Raw client IP, Access JWT, session token, CSRF token, and email are not written to the rate-limit table.
- The limit is enforced before Access JWT verification. This is an application-level per-IP control; Cloudflare Access policy/rate controls remain an independent perimeter layer.
- Missing client-IP context or rate-limit storage errors fail closed with HTTP 503.

Authentication audit events are written to the existing `audit_events` table for successful Admin login, denied login (including origin, Access assertion, authorization, rate-limit and CSRF denials), and successful logout. Events use a server-generated correlation ID and the authenticated principal ID when known. Metadata is restricted to a short reason code; raw IP, email, JWTs, cookies, CSRF values, and request bodies are excluded.

Successful login is not returned unless its audit write succeeds; the newly-created session is revoked if that audit write fails. Logout revokes the session before writing its audit event. Denial responses fail closed with HTTP 503 if their audit write cannot be persisted.

Migration `0003_admin_login_rate_limits.sql` creates the isolated rate-limit table. Apply migrations 0001, 0002, and 0003 only to a newly-created isolated D1 database after review; no active or production database is changed by this branch work.

## 9. Generic Admin API authorization middleware — isolated implementation

`src/security/admin-authorization-middleware.mjs` now provides a shared guard for exact-route Admin API handlers.

For every registered request, the guard:

1. Requires and verifies the Cloudflare Access JWT (signature, issuer, audience and time claims through the existing verifier).
2. Resolves the active Admin identity and current active roles from the repository.
3. Hashes the opaque `__Host-nexora-session` cookie and requires an active, unexpired, non-revoked session belonging to the same principal as the Access identity.
4. Enforces the route's explicit allowed-role list.
5. For every method other than GET/HEAD, requires the exact configured Origin and the session-bound CSRF token.
6. Invokes the handler only after all checks pass; the handler receives a frozen context with principal ID, current roles, the declared permission identifier, and a server-generated correlation ID.

The Worker routes `/admin/api/*` through this guard. The default route registry is empty, so no Admin API endpoint is exposed unless an exact method/path entry is explicitly registered in `options.adminRoutes`. Wildcards, implicit role inheritance, and unknown routes are rejected. Each entry must provide a permission identifier, a non-empty allowlist of existing Admin roles, and a handler.

**Permission-model boundary:** the current schema has role assignments but no normalized permission-grant table. Therefore this slice enforces the explicit route-to-role allowlist supplied by the isolated Worker configuration; the permission identifier is carried into the handler context for traceability. It does not claim to implement database-backed per-principal permission grants or resource-level ownership/scope checks. Those must be designed and source-reviewed before sensitive business endpoints are registered.

Authorization denials are written to `audit_events` as `admin.authorization_denied` / `admin_api`, with only an allowlisted reason code and a correlation ID. If the denial audit cannot be persisted, the request fails closed with HTTP 503. Repository/storage errors also fail closed. Current roles are reloaded on each request, so role revocation takes effect on the next guarded request.

No Admin business route has been registered by this change. The Worker remains closed by default, and this feature branch does not alter any active Worker, D1 database, secrets, Telegram resource, or deployment.
