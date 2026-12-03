# API Route Security Inventory

**Baseline:** Upstream `fellarrusto/cloudflare-telegram-bot` commit `43f8936393ec4bbc06a9e7fb3e267eed766a3541`  
**Status:** Source-derived inventory and target controls; no route integration performed.

## Route inventory

| Route | Current upstream behavior | Required NEXORA control | Priority |
|---|---|---|---|
| `POST /` Telegram webhook | Parses JSON and dispatches update; no visible Telegram secret-header validation or update-ID deduplication | Verify `X-Telegram-Bot-Api-Secret-Token` before parsing; validate schema/body size; persist update ID idempotently; no side effects on rejected requests | P0 |
| `POST /api/messageto` | Compares static API key, resolves target, sends text | Replace generic shared key with scoped machine identity; schema/size/rate limits; explicit target allowlist; idempotency and audit | P0 |
| `POST /api/admin/login` | Compares plaintext configured username/password; signs 8-hour cookie | Password hash/managed identity, throttling, generic errors, CSRF/Origin design, session rotation/revocation, step-up for privileged actions | P0 |
| `GET /api/admin/users` | Returns full user list | Permission check and data minimization; pagination; no phone data | P0 |
| `PATCH /api/admin/users/:id` | Allows profile fields and `role=user/admin` update | Deny role changes in generic patch; validate ID and field allowlist; scope checks; owner-only dedicated role grant with step-up and audit | P0 |
| `DELETE /api/admin/users/:id` | Deletes by numeric path ID | Explicit permission, safe identifier, confirmation, retention/deactivation policy, audit; avoid irreversible deletion by default | P0 |
| `POST /api/admin/send` | Sends message to arbitrary numeric IDs | Disable arbitrary broadcast by default; owner-approved template/cohort; bounded unique IDs; preview, confirmation, rate limit, idempotency, per-recipient result | P0 |
| `GET /api/admin/groups` | Lists registered groups | Remove unless NEXORA product requirement; otherwise permission and pagination | P2 |
| `DELETE /api/admin/groups/:id` | Deletes group by numeric ID | Remove unless approved requirement; otherwise explicit permission, validation, audit | P2 |
| `POST /api/admin/upload` | Accepts photo/audio File and uploads to storage chat | Remove unless approved; enforce byte limit, MIME sniffing, allowlist, auth, malware/content policy, audit | P1 |
| `GET /api/admin/scheduled` | Lists scheduled messages | Permission, pagination, scoped cohort metadata; do not expose unnecessary recipient identifiers | P1 |
| `POST /api/admin/scheduled` | Accepts sendAt/targets and stores scheduled send | Permission, strict timestamp, bounded unique recipients, approved template/cohort, payload limits, idempotency | P1 |
| `DELETE /api/admin/scheduled/:id` | Cancels/deletes by numeric ID | Permission, ownership/state transition, audit; cancellation race semantics | P1 |
| `GET /` | Redirects to admin panel | Explicit public landing/health behavior; do not leak admin assets or sensitive metadata | P2 |
| `GET *` | Serves SPA assets | Static asset allowlist and correct cache/security headers; never use SPA fallback for API routes | P1 |

## Global requirements

- Authenticate before parsing expensive or side-effecting requests where practical.
- Authorize every route server-side with an explicit permission and resource scope.
- Validate JSON shape, content type, request size, IDs, strings, timestamps, arrays, and media before side effects.
- Return stable error codes; never return secrets, stack traces, SQL details, or raw provider payloads.
- Log actor, action, resource, outcome, correlation ID, and timestamp; redact secrets and unnecessary personal data.
- Use idempotency for webhooks, broadcasts, and scheduled per-recipient delivery.
- Apply rate limits by principal and operation.
- Keep browser cookie routes protected by CSRF tokens and Origin validation; machine-to-machine routes require separate auth.
- Add a negative test for every route proving unauthenticated/unauthorized access is rejected before business logic.

## Explicitly out of scope

No MT5/SP2L endpoints, customer trading credentials, automatic signal publishing, or automated execution are included.
