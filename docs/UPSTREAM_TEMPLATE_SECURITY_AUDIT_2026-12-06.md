# Upstream Telegram Bot Template — Security and Adoption Audit

Date: 2026-12-06
Review type: read-only source audit
Reviewed repository: fellarrusto/cloudflare-telegram-bot
Pinned commit: 43f8936393ec4bbc06a9e7fb3e267eed766a3541
License: MIT
Decision status: owner adoption decision pending; current engineering recommendation is **do not adopt or deploy as-is**.

No upstream code was copied into NEXORA. No Worker, D1 database, Telegram bot, secret, channel, customer record, or production configuration was changed.

## 1. Source identity and license

- Repository: https://github.com/fellarrusto/cloudflare-telegram-bot
- Exact reviewed commit: https://github.com/fellarrusto/cloudflare-telegram-bot/commit/43f8936393ec4bbc06a9e7fb3e267eed766a3541
- License file at the pinned commit: https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/LICENSE
- License: MIT, copyright notice for Filippo Leonelli (2026).

The MIT license permits use, modification, distribution, sublicensing, and sale subject to retaining the copyright and permission notice in copies or substantial portions. The software is provided without warranty. Any future reuse must preserve the required notice and receive a separate NEXORA code-review/adoption approval.

## 2. Architecture and build inventory

The pinned source contains:
- Cloudflare Worker entrypoint with Hono HTTP app.
- Telegram webhook, command router, registration flow, Telegram client.
- D1 repositories for users, groups, and scheduled messages.
- Vue SPA admin panel.
- Cron trigger every minute for scheduled delivery.
- Root package uses Hono ^4.12.26, TypeScript ^5.5.0, Wrangler ^3.60.0.
- UI package uses Vue ^3.5.0, Vite ^5.4.0, Tailwind ^4.0.0, TypeScript ^5.5.0, and vue-tsc ^2.1.0.
- Root build invokes npm --prefix ui ci && npm --prefix ui run build; deploy script invokes wrangler deploy.
- wrangler.toml defines a D1 binding, static UI assets, and a one-minute Cron trigger. Its database ID is a placeholder in the reviewed source.

This is a full starter application, not merely a Telegram command library. Copying it wholesale would introduce a second application runtime, admin surface, data model, scheduler, and deployment configuration into NEXORA.

## 3. Critical security and product mismatches

### P0 — Unauthenticated webhook and missing update idempotency

Source: [src/http/app.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/http/app.ts)

- POST / parses the JSON body and dispatches the update without verifying Telegram's X-Telegram-Bot-Api-Secret-Token.
- No request byte limit or schema gate is visible at this route.
- No durable Telegram update_id deduplication is performed before dispatch.
- The route returns HTTP 200 after dispatch completes, but there is no authenticated/idempotent webhook boundary.

NEXORA must retain its separate webhook-secret verification, bounded parsing, update-ID idempotency, and lease-fenced side-effect design. Do not copy this route.

### P0 — Shared-secret privilege escalation

Source: [src/services/promote.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/services/promote.ts), [src/router/router.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/router/router.ts)

- A hidden /promote <code> command grants the admin role to any registered user who knows the shared ADMIN_SECRET.
- Hiding the command from /help does not provide authorization.
- This is incompatible with NEXORA's controlled first-owner provisioning, explicit role grants, and no-public-promotion policy.

Do not copy or enable this flow.

### P0 — Admin login and authorization are insufficient

Source: [src/http/admin/routes.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/http/admin/routes.ts)

- Login compares submitted username/password directly to configured environment values.
- The resulting signed cookie lasts eight hours and uses SameSite=Lax; the routes do not implement NEXORA's Access identity mapping, separate internal session record, session revocation, exact-Origin/CSRF contract, or five-attempt rate limit.
- Middleware checks only whether the signed cookie equals ok; it does not apply route-specific role or resource-scope authorization.
- Generic user PATCH accepts role=user/admin, plan, status, credits, phone, and notes. A generic profile endpoint can therefore change privilege and entitlement state.
- User deletion is directly exposed.
- No per-action administrative audit or step-up control is present in these routes.

NEXORA's Cloudflare Access + internal NEXORA authentication model must remain authoritative. Do not copy the upstream admin routes or cookie model.

### P0 — Phone-number collection conflicts with data minimization

Source: [src/flows/registration.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/flows/registration.ts), [schema.sql](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/schema.sql)

- Registration explicitly asks the user to share a phone number using Telegram's contact keyboard.
- The phone number is persisted in bot_users.phone and exposed in the admin user model/UI.
- NEXORA's current data-minimization proposal does not collect phone numbers by default.

Do not copy the phone-collection flow or phone column without a separately approved product/legal requirement.

### P0 — Telegram send responses are not validated

Source: [src/core/telegram/client.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/core/telegram/client.ts)

- sendMessage and sendMedia await fetch but do not inspect HTTP status or the Telegram response envelope.
- A resolved HTTP request with an HTTP error or Telegram ok:false can therefore be treated by callers as successful completion.
- uploadMedia does parse ok and the response payload, but this validation is not shared with ordinary send methods.

NEXORA must use its source-reviewed response classifier and require complete normalized evidence bound to the exact attempt and destination.

### P0 — Broadcast and machine API are too broad

Sources: [src/http/admin/routes.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/http/admin/routes.ts), [src/http/app.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/http/app.ts)

- Admin send accepts arbitrary numeric recipient IDs and sends a free-form message.
- The external POST /api/messageto route uses one shared API key and a free-form target.
- No scoped machine identity, destination allowlist, bounded cohort policy, explicit approval, per-recipient idempotency, or durable delivery audit is implemented in these routes.

Do not copy or expose these routes. NEXORA's four-destination allowlist and isolated Outbox are separate controls and do not authorize a generic broadcast API.

### P1 — Scheduled delivery has record-level, not recipient-level, state

Sources: [src/jobs/scheduler.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/jobs/scheduler.ts), [src/repositories/d1ScheduledRepository.ts](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/src/repositories/d1ScheduledRepository.ts), [migrations/0001_init.sql](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/migrations/0001_init.sql)

- A scheduled row stores all targets as one JSON array and has one overall status.
- Cron reads all due pending rows without a durable claim/lease.
- Recipients are sent sequentially; only after the loop does the row become sent.
- If a recipient fails after earlier recipients succeeded, the row is marked failed without durable per-recipient outcome.
- The design cannot safely resume an individual recipient or prove which recipients received a message.
- Because ordinary send methods ignore Telegram response status/envelopes, the scheduler may also mark a row sent when Telegram returned an API-level failure.

NEXORA requires independent per-destination delivery records, idempotency, leases, classified outcomes, attempt evidence, and explicit UNKNOWN handling. Do not copy this scheduler.

### P1 — Data model is not suitable for NEXORA without redesign

Source: [schema.sql](https://github.com/fellarrusto/cloudflare-telegram-bot/blob/43f8936393ec4bbc06a9e7fb3e267eed766a3541/schema.sql)

- Telegram IDs are stored as SQLite INTEGER rather than NEXORA's proposed TEXT identifiers.
- User table stores phone, names, notes, plan, credits, and a free-form role/status without the NEXORA principal/role/subscription/audit separation.
- No explicit CHECK constraints or foreign-key relationships are declared in the visible starter schema.
- Scheduled recipient lists are JSON in one row, not independently constrained per-recipient deliveries.
- No webhook update idempotency table is present in the upstream schema.

NEXORA's own minimized data-model proposal should be the basis for future schema decisions; this upstream schema should not be imported.

## 4. Additional review items

- Inspect the complete dependency lockfiles and run an approved dependency/security audit before any selective reuse. This source review records declared package ranges but does not claim an npm vulnerability scan was run.
- Review upload byte limits, MIME/content validation, storage-chat controls, scheduled timestamp validation, and error redaction before any reuse.
- Confirm whether the upstream repository has changed since the pinned commit before any future adoption review; this report is pinned to the exact commit above.
- Preserve the MIT copyright and permission notice if any substantial portion is reused.

## 5. NEXORA compatibility decision — proposed

**Recommendation: do not adopt the upstream application as-is.**

The template contains several direct conflicts with NEXORA's agreed safety model: /promote, phone collection, static admin credentials, role editing through generic PATCH, unauthenticated webhook handling, unvalidated Telegram send responses, broad broadcast APIs, and record-level scheduled delivery.

If a future owner-approved reuse decision is made, reuse should be selective and limited to reviewed, non-security-sensitive ideas or isolated UI components after independent dependency, license, source, and security review. Do not import its:
- webhook route;
- registration/phone-collection flow;
- /promote command;
- admin login or authorization routes;
- generic message-send API;
- scheduled delivery engine;
- D1 schema.

The existing NEXORA security primitives, hybrid admin-auth contract, data-minimization proposal, four-destination diagnostics, and Outbox/Attempt Ledger work remain the authoritative platform direction.

## 6. Open owner decisions and remaining audit tasks

- [ ] Owner accepts or rejects the proposed no-as-is-adoption recommendation.
- [ ] If selective reuse is desired, name the exact files/components for review.
- [ ] Run dependency/security audit against the pinned lockfiles; record results separately.
- [ ] Complete any remaining review of UI upload handling, media storage, timestamp validation, and error logging.
- [ ] Confirm that no upstream code has been copied into the NEXORA repository.

## 7. Safety record

- Read-only review of the pinned upstream commit only.
- No upstream code copied into NEXORA.
- No npm install, build, deploy, or dependency scan executed.
- No Worker deployment, D1 migration, Telegram API call, bot token access, channel message, customer invitation, payment, MT5 access, or production change.
