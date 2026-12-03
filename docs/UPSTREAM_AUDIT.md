# Upstream Template Security and Product Audit

**Project:** NEXORA  
**Upstream:** `fellarrusto/cloudflare-telegram-bot`  
**Audit date:** 2026-12-03  
**Status:** NOT APPROVED FOR DIRECT ADOPTION  
**Target branch:** `docs/upstream-audit-20261203`

## 1. Executive decision

The upstream project may be evaluated as a structural reference, but it must not be copied into the NEXORA application or deployed as-is.

The review identified material security, privacy, reliability, and product-boundary gaps. The current production Worker, `nexora-assistant`, remains separate and must not be modified as part of this audit. No MT5/SP2L integration, automated execution, or automatic signal publication is authorized by this document.

This is a source review, not a penetration test or a complete independent security assessment. Findings describe behavior visible in the reviewed source paths; absence claims are limited to the inspected implementation and must be rechecked against the exact upstream commit before adoption.

## 2. Scope and reviewed source paths

The review covered the following upstream areas:

- `src/http/app.ts` — HTTP application and webhook request path.
- `src/http/admin/routes.ts` — administrator login, session handling, and admin API routes.
- `src/router/router.ts` — Telegram command routing and dispatch.
- `src/services/promote.ts` — role-promotion command.
- `src/services/register.ts` and `src/flows/registration.ts` — registration flow.
- `src/middleware/auth.ts` — command and role access checks.
- `src/core/telegram/client.ts` — Telegram API client methods.
- `src/jobs/scheduler.ts` — scheduled-message delivery.
- `.dev.vars.example`, `.gitignore`, `package.json`, and UI package/source files.

The review was not a full line-by-line audit of every dependency, migration, test, or deployment setting. Before adoption, the exact upstream revision, complete file tree, database schema/migrations, test suite, dependency lockfiles, and deployment configuration must be pinned and reviewed.

## 3. Findings

### AUD-001 — Webhook request authentication is not visible in the reviewed request path

- **Severity:** Critical
- **Area:** Webhook / request trust boundary
- **Evidence:** `src/http/app.ts`
- **Observation:** The reviewed webhook path accepts the incoming request and parses its JSON payload without a visible validation of Telegram's `X-Telegram-Bot-Api-Secret-Token` header.
- **Risk:** An unauthenticated party may be able to submit forged update payloads if the route is reachable and no upstream control protects it.
- **Required remediation:** Validate the configured webhook secret header before parsing or processing updates; reject missing or incorrect values; use a dedicated secret stored only as a Cloudflare Secret; add tests for missing, incorrect, and correct secrets.
- **Acceptance criteria:** Every webhook request without the exact configured secret is rejected and causes no Telegram, database, or business-logic side effect.

### AUD-002 — Privilege escalation through the promotion command

- **Severity:** Critical
- **Area:** Authorization / role management
- **Evidence:** `src/services/promote.ts`, `src/router/router.ts`, `.dev.vars.example`
- **Observation:** The `/promote <code>` flow compares a supplied code with `ADMIN_SECRET` and promotes the caller to the administrator role when it matches.
- **Risk:** Disclosure, reuse, or guessing of the shared code can grant administrative privileges outside a controlled owner workflow. Hiding the command from help is not a security control.
- **Required remediation:** Remove the command, handler, configuration variable, and associated tests/references. Do not replace it with another shared promotion secret.
- **Acceptance criteria:** No Telegram command or public-facing route can grant an administrator role. Role changes are restricted to a separately authenticated owner-controlled administrative action and are audited.

### AUD-003 — Admin API permits administrator-role assignment by an authenticated admin session

- **Severity:** High
- **Area:** Admin authorization / role separation
- **Evidence:** `src/http/admin/routes.ts`
- **Observation:** The reviewed user-update API permits a session-authorized administrator to set a user's role to `admin`.
- **Risk:** A compromised or misused ordinary admin session can create additional administrators, weakening separation of duties and recovery controls.
- **Required remediation:** Define distinct owner and admin capabilities. Restrict granting/revoking owner or administrator privileges to the owner role; require re-authentication for sensitive role changes; record actor, target, previous role, new role, timestamp, and outcome.
- **Acceptance criteria:** Tests prove an ordinary admin cannot create, promote, or demote administrators or owners; only the designated owner workflow can perform approved role changes.

### AUD-004 — Admin session and browser request protections need hardening

- **Severity:** High
- **Area:** Admin authentication / browser security
- **Evidence:** `src/http/admin/routes.ts`
- **Observation:** The reviewed implementation uses a signed session cookie with an eight-hour lifetime and secure cookie attributes. Explicit CSRF-token or Origin validation was not visible in the inspected routes. Rate limiting or brute-force controls for login were also not evident in the reviewed implementation.
- **Risk:** Depending on deployment and browser behavior, login endpoints may be exposed to credential guessing and authenticated state-changing routes may be vulnerable to cross-site request forgery.
- **Required remediation:** Add rate limiting and progressive abuse controls to login; use strong password hashing or an established identity provider rather than plaintext environment-variable password comparison where applicable; implement CSRF protection for state-changing browser requests; validate Origin/Host where appropriate; rotate and protect session secrets; support session revocation and shorter configurable sessions.
- **Acceptance criteria:** Automated tests cover rate limits, invalid credentials, cookie flags, session expiry/revocation, CSRF rejection, and allowed-origin behavior.

### AUD-005 — Registration collects personal data not required by the current NEXORA product

- **Severity:** High
- **Area:** Privacy / data minimization
- **Evidence:** `src/services/register.ts`, `src/flows/registration.ts`, UI user-management fields
- **Observation:** The reviewed registration flow requests personal details including first name, last name, and phone number; the admin UI also exposes phone-related user data.
- **Risk:** Unnecessary collection and retention increase privacy, security, compliance, and breach impact. This is inconsistent with NEXORA's current onboarding requirements.
- **Required remediation:** Remove phone-number collection and other nonessential fields from registration, UI, API, database writes, exports, and logs unless a separately approved product requirement and privacy assessment justify them. Define retention and deletion behavior for any retained personal data.
- **Acceptance criteria:** New registration does not request or persist a phone number; tests verify that removed fields cannot be submitted through alternate API paths.

### AUD-006 — Telegram send methods can report false success

- **Severity:** High
- **Area:** Delivery reliability
- **Evidence:** `src/core/telegram/client.ts`
- **Observation:** Reviewed `sendMessage` and `sendMedia` methods await the HTTP fetch but do not consistently validate HTTP status and Telegram's JSON `ok` field before treating the operation as successful.
- **Risk:** Telegram API failures may be treated as successful delivery, causing lost messages, incorrect status, or misleading operator reporting.
- **Required remediation:** Validate HTTP status, parse the response, require `ok === true`, handle Telegram error payloads and retry metadata explicitly, and return typed success/failure results.
- **Acceptance criteria:** Tests simulate HTTP errors, malformed JSON, `ok: false`, rate limiting, and success; no failure case is recorded as delivered.

### AUD-007 — Scheduled delivery may duplicate messages after partial failure

- **Severity:** High
- **Area:** Scheduler / idempotency
- **Evidence:** `src/jobs/scheduler.ts`
- **Observation:** The reviewed scheduler marks a scheduled item after attempting delivery to its targets. If some targets succeed and a later target fails, a retry may resend to targets that already received the message.
- **Risk:** Duplicate broadcasts and inconsistent delivery reporting.
- **Required remediation:** Track delivery state per scheduled-message/recipient pair; use atomic claims or leases for workers; persist each recipient result independently; retry only failed or pending recipients; define idempotency keys and bounded retry/backoff behavior.
- **Acceptance criteria:** A test where recipient A succeeds and recipient B fails, followed by a retry, proves A is not sent a duplicate and B is retried according to policy.

### AUD-008 — External API and input-validation controls require a complete review

- **Severity:** High
- **Area:** API security / abuse prevention
- **Evidence:** `src/http/admin/routes.ts`, API route and middleware paths
- **Observation:** The inspected code includes API-key protection for at least one external message endpoint, but the available review did not establish consistent authentication, authorization, schema validation, payload limits, rate limits, or audit logging across every API route.
- **Risk:** Inconsistent controls can permit unauthorized actions, malformed data, resource exhaustion, or abuse of messaging capabilities.
- **Required remediation:** Inventory every route and HTTP method; classify public, user, admin, and owner actions; apply deny-by-default authorization; validate inputs with explicit schemas; cap request/body/media sizes; rate-limit sensitive operations; and log security-relevant events without secrets or unnecessary personal data.
- **Acceptance criteria:** A route-by-route authorization matrix exists and automated tests cover unauthenticated, underprivileged, malformed, oversized, and rate-limited requests.

### AUD-009 — Environment and repository secret hygiene is incomplete

- **Severity:** Medium
- **Area:** Configuration / source-control hygiene
- **Evidence:** `.dev.vars.example`, `.gitignore`
- **Observation:** The example configuration includes several privileged values and the reviewed ignore file is minimal.
- **Risk:** Local secrets, database files, exports, logs, or backups may be accidentally committed.
- **Required remediation:** Use clearly named placeholders in examples; store deployed secrets only in Cloudflare Secrets; expand ignore rules for environment files, local databases, logs, generated output, exports, backups, and customer data; add secret scanning and CI checks.
- **Acceptance criteria:** A clean checkout contains no real credentials; secret-scanning and repository hygiene checks pass; no sensitive runtime artifact is tracked.

### AUD-010 — Upstream admin UI is not the intended NEXORA customer experience

- **Severity:** Medium
- **Area:** Product fit / user experience
- **Evidence:** `ui/src/App.vue` and UI package files
- **Observation:** The Vue application is an internal administration panel with user, role, and scheduled-message management. It is not a Telegram Mini App or a finished NEXORA customer portal.
- **Risk:** Adopting it unchanged would expose irrelevant workflows and create a misleading product surface.
- **Required remediation:** Treat the UI as an optional internal admin reference only. Define separate operator and customer experiences, apply NEXORA branding, and implement only approved subscription/support/channel workflows.
- **Acceptance criteria:** Product requirements and role-based navigation are approved before UI adoption; no customer-facing surface exposes internal broadcast or privilege-management controls.

## 4. NEXORA non-negotiable boundaries

The following constraints apply to any future adaptation:

1. The existing production Worker `nexora-assistant` remains unchanged unless the owner explicitly approves a separate change with a rollback plan.
2. No MT5 or SP2L integration is part of this work.
3. No automated trade execution and no automatic BUY/SELL decision generation.
4. No automatic signal publication. Any future signal product requires a separately approved, source-controlled event contract and operational review.
5. VIP Signals and automated account execution are separate products; the initial bot does not require customers to connect trading accounts.
6. Collect only data necessary for an explicitly approved feature.
7. Customer account credentials, broker credentials, bot tokens, webhook secrets, and Cloudflare API tokens must never be requested in chat or committed to source control.
8. No upstream code is deployed directly to production.

## 5. Required workflow before adoption

1. **Pin source:** Record the exact upstream commit SHA, release/tag, license, and dependency lockfiles.
2. **Complete audit:** Review all source files, D1 schema/migrations, tests, CI workflows, Wrangler configuration, UI, and dependencies.
3. **Threat model:** Document trust boundaries, assets, actors, abuse cases, and owner/admin/customer permissions.
4. **Remediate:** Implement approved changes on an isolated feature branch, not in the production Worker.
5. **Test:** Add unit, integration, authorization, webhook, scheduler-idempotency, and regression tests.
6. **Isolated deployment:** Deploy only to a separate non-production Worker and separate test database/secrets.
7. **Review:** Require owner approval of the code diff, test evidence, configuration, and rollback procedure.
8. **Cutover:** Only after explicit approval; retain the existing Worker and a tested rollback path.

## 6. Open questions / not yet verified

The following must not be treated as passed until supported by source and test evidence:

- Complete D1 schema and migration review, including indexes, foreign keys, data retention, and deletion behavior.
- Full inventory of HTTP routes and exact authentication/authorization applied to each.
- Complete registration flow and every field persisted or logged.
- Dependency audit, lockfile integrity, known vulnerabilities, and maintenance status.
- CI configuration, test coverage, type-check/build reproducibility, and deployment permissions.
- Telegram webhook update replay behavior and duplicate-update handling.
- Scheduler concurrency behavior under simultaneous Cron invocations.
- Media upload validation, storage-chat permissions, and file-size/content restrictions.
- Admin login credential storage and deployment-secret handling across environments.
- License and attribution obligations for every upstream file that may be reused.

## 7. Approval status

**Current decision: HOLD — audit only.**

This document does not authorize copying upstream application code into NEXORA, installing dependencies, deploying a new Worker, modifying the current Worker, collecting customer data, or enabling any trading integration.

The next approval gate is completion of the open-source review and owner acceptance of the remediation plan.


## 8. Pinned upstream revision and expanded verification (2026-12-03)

### 8.1 Source identity

The upstream repository metadata and Git tree were queried directly. The reviewed default-branch head at audit time is:

- Repository: `fellarrusto/cloudflare-telegram-bot`
- Default branch: `main`
- Exact commit: `43f8936393ec4bbc06a9e7fb3e267eed766a3541`
- Commit message: `first commit`
- Commit date: `2026-06-22T14:14:14Z`
- Root tree SHA: `414f67334d4ab8f07f9c354523d254e766cd0cf6`
- License metadata: MIT; upstream `LICENSE` includes Copyright (c) 2026 Filippo Leonelli.

All expanded file observations below refer to that pinned commit, not an assumed moving branch.

### 8.2 Additional files inspected

The expanded pass fetched and reviewed:

- `wrangler.toml`, `src/config.ts`, `src/index.ts`
- `migrations/0001_init.sql`, `schema.sql`
- `package.json`, `ui/package.json`, and the existence/identity of both lockfiles from the Git tree
- `src/http/app.ts`, `src/http/deps.ts`, `src/http/admin/routes.ts`
- `src/jobs/scheduler.ts`
- `src/repositories/d1ScheduledRepository.ts`, `src/repositories/d1UserRepository.ts`, `src/repositories/d1GroupRepository.ts`
- `src/core/telegram/client.ts`
- `src/index.ts`, `src/models/user.ts`, `src/models/scheduled.ts`
- `src/router/router.ts`, `src/services/register.ts`, `src/flows/registration.ts`
- `src/services/messageto.ts`, `src/services/messaging.ts`, `src/services/promote.ts`, `src/middleware/auth.ts`
- `README.md`, `LICENSE`, `.dev.vars.example`

The recursive Git tree response was not truncated and contains no test directory or test files. This is a repository-tree observation; no test command was run.

### 8.3 Confirmed additional observations

1. **Webhook route and processing:** `src/http/app.ts` registers the Telegram update handler at `POST /`. The route parses JSON and dispatches it without a visible secret-header check or update-ID deduplication. The source comment says it always returns 200 to avoid Telegram retries, but exceptions from parsing, database access, or handler execution can escape before that response is returned. Therefore the comment does not establish an unconditional-200 guarantee.
2. **Cron overlap / atomic claim:** `src/index.ts` starts `runDueMessages` from every Cron invocation. `D1ScheduledRepository.listPending` selects pending rows, but no atomic claim, lease, or in-progress state is visible in the reviewed repository/scheduler path. Overlapping invocations can therefore select the same pending row and send concurrently. This is separate from the already documented partial-recipient retry duplication.
3. **Failure policy:** The scheduler marks an entire scheduled message `failed` after the first thrown delivery error. The pending query selects only `pending` rows, so this code path does not automatically retry that failed message. The current behavior is therefore a combination of possible duplicate sends under partial/overlapping execution and no automatic retry after a persisted failed status; it is not a robust retry queue.
4. **D1 schema:** Both `schema.sql` and `migrations/0001_init.sql` define `bot_users`, `bot_groups`, and `bot_scheduled`. The reviewed definitions contain no explicit foreign keys, CHECK constraints, or indexes. The migration comments require the two schema definitions to remain synchronized, but no automated synchronization check was identified in the reviewed tree.
5. **Scheduled input validation:** The admin scheduling route checks that `sendAt` and a non-empty `targets` array are present, and that non-text media has a `fileId`. It does not visibly validate ISO timestamp semantics, numeric/positive chat IDs, target count limits, duplicate targets, or message/media size limits before persistence.
6. **Admin API input validation:** The user patch route converts the path ID with `Number()` without an explicit finite/positive integer check. The send route accepts an array of IDs and message text but does not visibly cap the array length or validate each ID. The upload route checks that a `File` and allowed media kind are present, but no explicit byte-size or content inspection is visible in that route.
7. **Configuration and deployment:** `wrangler.toml` pins `compatibility_date = "2024-06-01"`, contains a placeholder D1 database ID, configures a one-minute Cron, and serves the built Vue SPA as assets. No distinct staging/production environment blocks were visible in the inspected configuration. These settings require an explicit environment design before any isolated deployment.
8. **Dependency and test status:** The repository contains root and UI lockfiles, but their packages were not installed and no vulnerability scan was run. The root package defines typecheck/build scripts but no test script. No CI workflow or automated test files appeared in the complete recursive tree returned for the pinned commit. Do not interpret this as a successful build, typecheck, dependency audit, or security test.
9. **Registration trust boundary:** `continueRegistration` accepts the contact phone number from `ctx.contact?.phoneNumber` but the reviewed code does not visibly verify that the contact belongs to the Telegram sender (for example, matching contact user ID to sender ID). It also accepts free-form first/last-name text without visible length or content limits. This reinforces the data-minimization finding and requires validation if any registration fields remain.
10. **Telegram delivery semantics:** `sendMessage` and `sendMedia` do not parse Telegram's response body at all; `uploadMedia` does inspect `ok` and the returned media object. The three methods therefore have inconsistent success semantics.

### AUD-011 — Scheduled jobs lack an atomic claim / overlap guard

- **Severity:** High
- **Area:** Scheduler concurrency / duplicate delivery
- **Evidence:** `src/index.ts`, `src/jobs/scheduler.ts`, `src/repositories/d1ScheduledRepository.ts`
- **Observation:** Each Cron invocation queries pending rows and begins sending without atomically claiming a row or acquiring a lease. No in-progress state or concurrency guard is visible in the reviewed path.
- **Risk:** Concurrent or overlapping invocations may process the same scheduled message and deliver it more than once, even without a recipient-specific failure.
- **Required remediation:** Implement an atomic database claim/lease with expiry and worker ownership, then persist recipient-level delivery state and idempotency semantics. Do not rely on an in-memory lock in a serverless Worker.
- **Acceptance criteria:** A concurrency test launches two scheduler workers against the same due row and proves only one can claim each recipient delivery.

### AUD-012 — Telegram contact ownership is not verified in registration

- **Severity:** Medium
- **Area:** Personal data integrity / registration validation
- **Evidence:** `src/flows/registration.ts`, `src/core/telegram/adapter.ts`
- **Observation:** The registration flow stores `ctx.contact.phoneNumber` but the inspected flow does not verify that the shared contact belongs to the Telegram account performing registration.
- **Risk:** A user may submit another person's contact, resulting in inaccurate or unauthorized personal-data association.
- **Required remediation:** Prefer removing phone collection entirely for NEXORA. If a future approved requirement needs it, require Telegram contact ownership validation, define purpose/retention, and test forged/third-party contact payloads.
- **Acceptance criteria:** Phone collection is absent unless separately approved; if enabled, only a contact whose Telegram user ID matches the authenticated sender is accepted.

### 8.4 Audit limitations still open

The pinned-source pass improves coverage but is not a complete security certification. In particular:

- No dependencies were installed; no `npm audit`, OSV scan, SBOM, build, typecheck, or runtime test was executed.
- Lockfile contents were not yet analyzed package-by-package for direct/transitive dependency risks.
- No dynamic testing, penetration testing, fuzzing, or Cloudflare deployment test was performed.
- No test suite exists in the pinned source tree; required tests must be authored as part of remediation.
- The admin Vue source was previously sampled for product fit, not exhaustively audited for every browser-side data flow.
- Cloudflare account-level access controls, D1 production data, secrets, and deployment settings were not accessed.

**Updated decision remains: HOLD — audit only.** No upstream application code has been added to NEXORA, no dependency installation or deployment has been performed, and the currently deployed NEXORA Worker has not been changed.
