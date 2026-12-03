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
