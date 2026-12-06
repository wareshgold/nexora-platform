# NEXORA Administrator Authentication — Hybrid Contract

Date: 2026-12-06
Status: agreed design constraints captured; implementation contract and deployment configuration still require review.
Scope: documentation only. This file does not create an administrator, configure Cloudflare Access, change secrets, or modify production.

## 1. Agreed authentication model

The accepted model is hybrid:

1. **Cloudflare Access** authenticates the upstream human identity.
2. **NEXORA internal authentication and authorization** maps that identity to an active NEXORA principal, issues an internal session, and enforces application roles and route permissions.

Cloudflare Access authentication alone is not NEXORA administrator authorization.

## 2. Upstream Access identity verification

The Worker must verify the Cloudflare Access JWT rather than trusting unverified headers or browser-supplied identity values.

Required checks:
- Verify the JWT signature using the configured Cloudflare Access JWKS.
- Validate the expected issuer.
- Validate the expected audience.
- Validate time-based claims such as expiry.
- Extract the verified identity only after cryptographic and claim validation.
- Map the verified email/identity to an existing active NEXORA principal.
- Require that principal to have an active administrator role.

A valid Access JWT with no matching active principal, or with no active admin role, must be denied.

Configuration values such as the Access team issuer, application audience, and protected hostname must be environment-specific. They must not be guessed, hardcoded from an unverified environment, or committed as secrets.

## 3. Internal NEXORA session

After upstream identity verification and active-principal authorization:
- NEXORA issues a cryptographically random opaque session token.
- Store only a cryptographic hash of the session token in the database; never persist the raw token.
- The browser cookie must be `Secure`, `HttpOnly`, and `SameSite=Strict`.
- Logout revokes the server-side session; clearing the browser cookie alone is insufficient.
- Every privileged request must revalidate the session and its active principal/role state.

Session lifetime, idle timeout, rotation cadence, concurrent-session policy, and recovery procedure remain explicit implementation decisions. Do not silently choose production values in code before review.

## 4. Request-level authorization and browser protections

Every privileged request must satisfy all of the following:
1. Valid Cloudflare Access identity.
2. Matching active NEXORA internal session.
3. Active principal and role.
4. Route-specific permission.
5. Exact allowed `Origin` validation for browser-originated state changes.
6. CSRF validation for state-changing browser requests.

Do not rely on hidden UI controls, client-side role values, or a successful Access login as authorization.

## 5. Roles

The agreed role names are:
- `owner`
- `operations_admin`
- `support_agent`
- `billing_admin`

The complete permission matrix is not yet frozen. Each route/action must have an explicit allowlist. Default behavior is deny. Do not infer permissions merely from role names.

The first owner principal must be created through controlled provisioning. There is no public signup or self-service privilege bootstrap.

## 6. Explicitly prohibited paths

- No public administrator signup.
- No shared static administrator password.
- No browser-side role promotion or role selection.
- No `/promote` endpoint or equivalent privilege-escalation shortcut.
- No trusting an email, role, or principal ID supplied by the browser.
- No granting admin access solely because a user passed Cloudflare Access.

## 7. Rate limiting and audit privacy

- Apply the agreed baseline limit of 5 authentication attempts per 15 minutes per IP.
- Fail closed if the rate-limit dependency is unavailable for privileged authentication paths.
- Administrative audit events must not contain raw IP addresses, raw email addresses, JWTs, session tokens, or CSRF tokens.
- Audit records should identify the action and outcome without storing authentication secrets or unnecessary personal data.
- Any pseudonymous IP/account correlation design requires a separate privacy/security review; do not assume one here.

## 8. Required data concepts — proposed, not yet migrated

The implementation will need reviewed representations for:
- administrator principals and their active/inactive state;
- role assignments;
- internal sessions with hashed token material, expiry/revocation state, and timestamps;
- administrative audit events.

Exact table names, columns, foreign keys, retention windows, indexes, and migration ordering remain open until the schema is reviewed. This document does not authorize a D1 migration.

## 9. Minimum test matrix before enabling admin routes

- Missing, malformed, expired, wrong-issuer, wrong-audience, and invalid-signature Access JWTs are rejected.
- Valid Access identity without an active NEXORA principal is rejected.
- Inactive principal or inactive role is rejected.
- Valid Access identity plus valid active internal session and permitted role succeeds.
- Expired, revoked, unknown, or mismatched internal session is rejected.
- Logout revokes the session server-side.
- Role changes and principal deactivation take effect on subsequent requests.
- Wrong or absent Origin is rejected for protected browser state changes.
- Missing, invalid, or replayed CSRF token is rejected.
- Each role is denied routes outside its explicit permission matrix.
- Rate limit allows no more than 5 attempts in the agreed 15-minute window.
- Audit output contains no raw IP, email, JWT, session token, or CSRF token.
- Failure of Access verification, session storage, audit persistence, or rate limiting does not fail open.

## 10. Open decisions before implementation

1. Exact Cloudflare Access issuer, audience, hostname, and policy configuration per environment.
2. First-owner provisioning operator, verification, and recovery procedure.
3. Session TTL, idle timeout, rotation, and concurrent-session policy.
4. Final role-to-route permission matrix.
5. Audit event schema, retention, and integrity protection.
6. Rate-limit storage and behavior under D1/Worker failures.
7. Whether upstream Access policy requires MFA and which identity providers are allowed.
8. Data retention and deletion requirements for administrator identity records.

## 11. Safety boundary

- No production Worker deployment or configuration change.
- No production D1 schema or data mutation.
- No secret creation, reading, rotation, or disclosure.
- No public admin signup or first-owner creation.
- Admin routes remain disabled/inaccessible until implementation, tests, and explicit owner approval are complete.

## 12. Read-only implementation audit — 2026-12-06

The existing `feature/security-p0-20261203` branch already contains an isolated implementation slice. This is code/test review only; it is not evidence of a deployed Access application or a production Admin system.

### Present in isolated source

- `src/security/cloudflare-access.mjs` verifies RS256 signatures using the `kid`-selected Cloudflare Access JWKS key and validates exact issuer, configured audience, `exp`, and optional `nbf` with a bounded 30-second clock allowance.
- `src/security/admin-auth-handler.mjs` implements `POST /admin/auth/login`, `GET /admin/auth/me`, and `POST /admin/auth/logout`.
- `D1SecurityRepository.findActiveAdminByEmail()` requires an active `admin_access_identities` mapping, active principal, and at least one active human-admin role.
- Session and CSRF tokens are independently generated from 32 random bytes; only SHA-256 hashes are stored.
- The session cookie is `__Host-nexora-session`, Secure, HttpOnly, SameSite=Strict, Path=/; the separate CSRF cookie is Secure, SameSite=Strict, Path=/ and intentionally readable by same-origin application code.
- Login requires exact Origin, verified Access identity, active principal/role, configured session TTL, and a D1-backed per-IP rate limit of five attempts per 15 minutes. Missing client IP and rate-limit storage errors fail closed.
- Login/logout/denial and generic Admin authorization denials write minimal audit events. Raw IP, email, JWT, cookie, session token, CSRF token, and request body are excluded.
- `src/security/admin-authorization-middleware.mjs` enforces exact registered method/path, Access identity, matching active session, current role allowlist, and CSRF/Origin for unsafe methods.
- The Worker factory exposes the three authentication routes. Its Admin API route registry is empty by default; no Admin business route is currently registered.

### Gaps still open — do not mark Admin security complete

1. **Access perimeter configuration:** no isolated Cloudflare Access application/policy has been evidenced as configured; issuer, audience, hostname, allowed identity provider, and MFA policy must be verified in the isolated environment.
2. **JWKS hardening:** the current verifier fetches the JWKS endpoint on each verification. Add bounded caching and key-rotation/unknown-`kid` tests before a production-facing deployment.
3. **Session lifecycle:** configured TTL is bounded to 300–28,800 seconds, but the approved production TTL, idle timeout, rotation, concurrent-session policy, and recovery procedure are not frozen. Session revocation on role change/suspension and step-up authentication for sensitive actions remain open.
4. **Authorization model:** middleware enforces a configured exact-route role allowlist. The permission identifier is currently trace metadata, not a database-backed permission grant. Resource-level ownership/scope checks must be implemented for sensitive business routes.
5. **Provisioning:** first-owner and Access-identity provisioning/recovery remain controlled out-of-band operations; no public bootstrap route is permitted.
6. **Rate limiting:** current implementation is per-IP. Per-account or identity-level controls, retention/cleanup of rate-limit rows, and production policy integration remain open.
7. **D1 integration:** current Admin tests use synthetic repositories/SQLite-backed tests. The Remote D1 staging validation performed for the Attempt Ledger does not validate Admin identity/session/rate-limit behavior on Cloudflare D1.
8. **Operational controls:** define emergency revocation, audit review, alerting, and failure recovery before any Admin business route is registered.

### Required next validation

- Add JWKS caching and key-rotation tests.
- Test the Access identity mapping, principal/role revocation, session revocation, rate limiting, and audit-failure behavior against disposable Remote D1.
- Add negative tests for every future exact-route role/resource policy.
- Verify Cloudflare Access policy and isolated Worker bindings without touching the deployed `nexora-assistant`.
- Keep the Admin API route registry empty until the permission matrix and resource-scope model are approved.

