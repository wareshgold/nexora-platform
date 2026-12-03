# NEXORA P0 Implementation Notes

**Branch:** `feature/security-p0-20261203`  
**Status:** Initial isolated security primitives and unit tests added; route integration pending  
**Production:** Existing `nexora-assistant` Worker remains unchanged.

## 1. Work completed in this branch

- Added a Telegram webhook secret verifier using Web Crypto.
- Added a deny-by-default role/permission map for Owner, Operations Admin, Support Agent, Billing Admin, and Customer.
- Added separate customer resource-scope checks for support, billing, and customer principals.
- Added reusable validators for positive identifiers, bounded unique ID arrays, ISO timestamps with explicit timezone, bounded strings, and browser Origin allowlisting.
- Added Node built-in test files for these primitives; no third-party test dependency is required to execute them.

## 2. Important integration contract

These modules are not security controls until every relevant route uses them. In particular:

1. Call `verifyTelegramWebhookSecret` before JSON parsing, database access, or Telegram side effects on the webhook route.
2. Return an authorization failure before loading or mutating protected resources.
3. Do not infer identity or role from request body fields, Telegram usernames, or UI state.
4. Load the authenticated principal from a server-verified session; then check permission and resource scope.
5. Keep `ROLE_GRANT` owner-only and put role changes behind a dedicated owner-only, step-up-authenticated operation.
6. Apply route-defined maximums to `parseUniquePositiveIds`; no business limit is silently invented in the shared helper.
7. Apply `hasAllowedOrigin` to cookie-authenticated state-changing browser routes. Machine-to-machine endpoints must have separate authentication and explicit route policy.
8. Validate request schemas and size limits before processing uploaded files or sending Telegram messages.

## 3. Known limitations

- No session implementation, password hashing, CSRF token lifecycle, login throttling, or revocation store is implemented yet.
- No D1 schema or migration has been changed.
- No API route is wired to these helpers yet.
- JavaScript does not guarantee formal constant-time execution; the webhook helper avoids a direct early-exit string comparison but must not be described as a formal constant-time primitive.
- The permission map is a policy baseline, not a complete authentication/authorization system. Owner provisioning, step-up authentication, audit events, and resource ownership lookups remain required.
- The validators do not set product-specific message length, upload size, recipient count, or rate limits. Those values must be explicitly approved and configured at route level.

## 4. Local test command

From the repository root, with Node.js available:

```powershell
node --test tests/security/*.test.mjs
```

This command uses Node's built-in test runner and does not require `npm install`.

## 5. Next parallel work packages

- Webhook route integration and duplicate-update idempotency design.
- Session, CSRF, Origin, login throttling, and revocation design.
- D1 schema redesign with data minimization and explicit constraints.
- API route-by-route authorization inventory and negative tests.
- Telegram client response validation and scheduler delivery correctness.

No production Worker, webhook configuration, or production database was modified.
