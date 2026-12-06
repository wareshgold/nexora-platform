# NEXORA — Current Project Roadmap

Snapshot date: 2026-12-06
Working repository: `wareshgold/nexora-platform`
Repository default branch: `main`
Documentation PR target: `develop`
Attempt Ledger PR base: `feature/security-p0-20261203`
Roadmap status: engineering and controlled infrastructure foundation; not production-release ready.

This snapshot supplements the living control document `docs/operations/NEXORA_MASTER_PROJECT_CHECKLIST.md` and the original `docs/DEVELOPMENT_PLAN.md`. The master checklist remains the detailed task register; this roadmap is the current executive view across Telegram, delivery, security, administration, subscriptions, source admission, and release operations. It does not authorize deployment, customer activation, payment collection, signal publication, or trading execution.

## 1. Product and safety baseline

### Confirmed foundation

- NEXORA public brand and positioning are established: **Precision. Intelligence. Infrastructure.**
- Persian and English public Telegram channels are configured.
- Persian and English VIP channels are private.
- Telegram assistant command foundation exists: `/start`, `/help`, `/services`, `/channels`, `/about`, `/contact`.
- The existing `nexora-assistant` Worker is the protected deployed endpoint; it must not be overwritten during isolated development.
- Owner-reported, not independently verified: the same logo/profile image is set on all four channels; six introductory posts were published in matching order in both Persian and English public channels; English channel text was updated and pinned. Exact Telegram state, descriptions, links, RTL/LTR rendering, and four-destination permissions remain unverified.
- VIP membership activation, payment collection, customer onboarding, and real signal publishing remain gated.

### Non-negotiable boundaries

- No production Worker deployment or replacement without explicit owner approval.
- No production D1 migration or data mutation as part of routine engineering.
- No Telegram message publication or customer invitation without explicit authorization.
- No bot token, Cloudflare token, webhook secret, customer record, or account credential in Git.
- Keep Research, Demo, and Real explicitly separated.
- Automated trading and any MT5/strategy-engine integration remain separately authorized work, not part of this infrastructure phase.
- AI may assist research, engineering, validation, documentation, and analytics; it does not define canonical trading rules or issue production BUY/SELL decisions.

## 2. Completed foundations

### Repository and Telegram foundation

- Private repository created with `main` and `develop`.
- Security and secret-handling baseline committed.
- Telegram VIP channel foundation merged (PR #1).
- Isolated Telegram access diagnostics merged (PR #2).
- CI/security corrections merged (PR #3).
- Four-destination read-only diagnostics merged (PR #4): `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, `VIP_EN`.
- Read-only diagnostics are fail-closed and require separately configured exact numeric channel IDs.

### Security and delivery engineering

- Isolated P0 security work includes migrations 0001–0003 and read-only diagnostics.
- Attempt Ledger design, implementation, and evidence audit are under review in PRs #5, #6, and #8; they are not merged. PR #8's D1 total_changes correction uses UPDATE RETURNING for trigger-backed repository transitions. The code-fix commit `4ea9072...` passed CI runs #128–#129; audit/documentation heads `89b8825...` passed run #131. The newest audit-only head `51ea0ed...` has run #132 in progress.
- Disposable Remote D1 staging database exists: `nexora-attempt-ledger-staging-20261205`, UUID `4610ae8b-7ff9-41b4-94f1-0df339cf6a4f`, region WEUR.
- Migrations 0001–0006 have been applied to that staging database only.
- Remote evidence-integrity probes passed: accepted evidence persisted; accepted-evidence rewrite and incomplete acceptance were rejected.
- Independent concurrent Remote D1 claim experiment passed for one synthetic delivery: one claim changed the row, the competing claim changed zero rows, and read-back showed exactly one IN_FLIGHT attempt and one CLAIMED audit row.
- GitHub Actions runs #121–#123 passed on PR #8 head `1d38734...`; after recording remote race evidence, runs #124 and #125 also passed on updated PR #8 heads. Latest audited PR #8 head `e971c69...` has successful run #125.

## 3. Active pull requests — all Draft, none merged

| PR | Scope | Current status | Next gate |
|---|---|---|---|
| #5 | Attempt Ledger design closure | Open, Draft; docs-only | Reconcile design decisions with implementation and evidence; then review |
| #6 | Attempt Ledger implementation, migration 0005, local/remote validation | Open, Draft | Review implementation against #5 and #8; close remaining remote transition probes |
| #8 | Evidence immutability, migration 0006, retry/reconciliation audit | Open, Draft; D1 total_changes code fix passed CI #129; run #132 validating latest audit-only head | Remote D1 Worker-binding verification; transition probes; final review |
| #9 | Current NEXORA roadmap and workstream gates | Open, Draft; documentation only | Review task inventory and merge when approved |
| #10 | Hybrid Admin authentication contract and implementation audit | Open, Draft; documentation only | Review accepted constraints and remaining security gaps |
| #11 | Upstream Telegram template security/adoption audit | Open, Draft; read-only source audit, MIT license identified | Owner decision on no-as-is adoption recommendation; dependency audit remains open |

Do not merge these PRs merely because individual tests pass. Review dependency order, branch bases, migration compatibility, CI on final heads, and the complete diff first.

## 4. Priority workstreams

### P0 — Resolve branch and integration alignment before merging

Current GitHub state has different PR bases:
- Attempt Ledger PRs #5, #6, and #8 target `feature/security-p0-20261203`.
- Documentation PRs #9, #10, and #11 target `develop`.
- Repository default branch is `main`.
- The detailed master checklist and merged security/channel foundation are on the feature/security integration branch.

Before merging any of these Draft PRs:
1. Confirm the intended path from feature/security to develop and main.
2. Confirm whether the documentation PRs should target develop or the feature/security integration branch.
3. Confirm the dependency order for PR #5, #6, and #8 and whether their migrations should land together.
4. Ensure the final review sees the merged code and documentation in one coherent integration branch.
5. Do not merge a PR merely because its own branch is clean; branch ancestry and target alignment are part of acceptance.

### P0 — Verify four Telegram destinations before any staging integration

The current operations inventory still treats all four numeric chat IDs, channel types, bot membership, admin roles, and posting permissions as unverified. Merged read-only diagnostics are not proof until run against the exact configured destinations in an approved isolated environment.

1. Verify `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, and `VIP_EN` independently using read-only Telegram inspection.
2. Confirm exact username, numeric chat ID, public/private type, bot membership, administrator role, and required post/media permissions.
3. Record verifier, timestamp, method, and redacted evidence in an access-restricted inventory; do not commit private invite links or secrets.
4. Inspect both public channels for six-post sequence, language parity, pinned message, descriptions, formatting, and links.
5. Keep customer channels out of synthetic tests; use isolated test destinations.

Acceptance: four individually verified destinations and redacted timestamped evidence. No test post is required or authorized.

### P0 — Source admission and event semantics remain blocked

The existing read-only V3.1 source audit distinguishes `CANDIDATE`, `ORDER_ATTEMPT`, `ORDER_RESULT`, `TELEGRAM_SIGNAL`, `PENDING_ORDER_LIFECYCLE`, `TELEGRAM_DEAL_LIFECYCLE`, and `POSITION_LIFECYCLE`. The existing deal-notification outbox is not a new-signal producer. The inspected runner is Demo/research, not an approved live customer source. An existing formatter's static `TP (1R)` label conflicts with the inspected `TP_R=4.0` configuration and must not be reused.

1. Owner must choose whether any first publication scope is clearly labelled Demo/research notices only, or whether trading-event publication waits for a separately approved live source.
2. Approve exact source component and immutable source version.
3. Prove a source-owned immutable event ID and uniqueness/retention; do not assume deal ticket, order ticket, timestamp, or current signal key is globally unique.
4. Approve eligible event classes and whether signal emission occurs before or after verified pending-order registration.
5. Resolve entry, fill, SL/TP, direction, symbol, risk, timestamp, partial-fill, cancellation, expiry, close, and outcome semantics from source evidence.
6. Resolve order/deal/position lifecycle correlation, conflicting metadata behavior, and Demo/Research/Real provenance.
7. Approve public/VIP routing and customer-facing lifecycle wording.
8. Only then freeze a versioned machine schema and create synthetic fixtures from approved source semantics.

Acceptance: owner-approved, source-referenced event mapping. No inferred trade semantics or AI-generated/AI-approved decisions.

### P0 — Close Attempt Ledger safely
### P1 — Finish isolated Worker and upstream template decisions

The exact upstream baseline is `fellarrusto/cloudflare-telegram-bot` at commit `43f8936393ec4bbc06a9e7fb3e267eed766a3541`; its license is MIT. The route inventory and read-only security/adoption audit are now documented in PR #11. The current engineering recommendation is not to adopt/deploy it as-is; final owner decision, dependency scan, and remaining UI/media review are open.

1. Verify the upstream repository license and exact pinned source revision.
2. Complete audit of routes, Telegram handlers, authentication, authorization, database schema, UI/build setup, dependencies, and install scripts.
3. Identify phone-number collection and remove it unless separately approved.
4. Identify and redesign unsafe privilege-escalation paths.
5. Verify webhook secret validation and request handling.
6. Produce a documented adopt/reject decision before importing template code.
7. Decide whether the existing public test Worker `nexora-p0-d1-check` is still needed; disable/delete only after confirming it is not required for ongoing diagnostics.
8. Keep all development Worker/D1 resources isolated from the deployed `nexora-assistant`.

### P1 — Administrator identity and access control

The accepted model is **Cloudflare Access + internal NEXORA authentication**. Cloudflare Access authenticates the upstream human identity; NEXORA must separately map it to an active principal and active admin role, issue an internal session, and enforce route permissions.

Agreed constraints now recorded in PR #10:
- Verify Access JWT signature through JWKS and validate issuer, audience, and time claims.
- Require verified identity to map to an active NEXORA principal with an active admin role; Access alone is not authorization.
- Issue random opaque internal sessions; store only session/CSRF hashes.
- Use Secure, HttpOnly, SameSite=Strict cookies; logout revokes the server-side session.
- Privileged requests require matching Access identity, active session, role/route authorization, exact Origin, and CSRF.
- Roles: `owner`, `operations_admin`, `support_agent`, `billing_admin`.
- Rate limit: 5 authentication attempts per 15 minutes per IP.
- Audit excludes raw IP, email, JWT, session token, and CSRF token.
- No public signup, shared password, browser-side role promotion, or `/promote`; first owner requires controlled provisioning.

Remaining: final route permission matrix, Access issuer/audience/hostname configuration per environment, first-owner provisioning/recovery, session TTL/rotation/concurrent-session policy, audit retention, rate-limit failure behavior, and exact integration tests. No admin route is enabled until implementation and review pass.

### P1 — User, VIP entitlement, and subscription model

Commercial policy is still open. Before implementing billing or automated access, obtain owner decisions on:
- final VIP product names and included service;
- price and currency;
- subscription duration and start-time rule;
- payment provider and trusted payment confirmation;
- manual vs automatic renewal;
- cancellation effective time;
- refund and chargeback policy;
- grace period, failed-renewal, trial, suspension, and reinstatement rules;
- whether Persian and English VIP channels are one entitlement or separate entitlements;
- support and dispute process.

After decisions:
1. Define minimal principal and entitlement data model, audit events, retention, and deletion rules.
2. Verify payment callbacks cryptographically and idempotently; never treat screenshots or a Telegram username as payment proof.
3. Implement least-privilege invite issuance/join approval and revocation.
4. Test expiry, refund, chargeback, duplicate/delayed/replayed callbacks, and concurrent grant/revoke.
5. Do not collect broker credentials, payment-card data, or unnecessary personal data.


### P1 — Telegram delivery and operational reliability

1. Keep the four-destination diagnostics read-only until send authorization is separately approved.
2. Complete Attempt Ledger validation and review the send-response evidence contract.
3. Verify the pure response classifier against the official Bot API contract: complete `ok=true`, positive `message_id`, exact configured `chat.id`, expected `chat.type`, positive `date`, and exact attempt-context binding; reject `message_id=0` for ordinary immediate sends.
4. Preserve chat-scoped Telegram message identity `(chat_id, message_id)` and keep definite rejection, retryability, ambiguity, and quarantine separate.
5. Define bounded redacted response-evidence retention; a digest alone is not independently inspectable evidence.
6. Test partial destination success and provider acceptance followed by local persistence failure; document at-least-once duplicate risk.
7. Complete webhook update deduplication and route integration; add scheduled-delivery/Cron orchestration and verify lease-expiry processing is reliably invoked.
8. Add operational health/heartbeat and structured, secret-safe logs.
9. Define alerting for webhook failures, stuck deliveries, expired leases, and D1 errors.
10. Document operator recovery procedures without allowing an ambiguous send to be resent automatically.

### P2 — Public channel and service readiness

1. Review Persian and English channel descriptions, pinned navigation, service descriptions, support/contact route, and posting cadence for consistency.
2. Keep public content transparent about Research, Demo, and Real status.
3. Avoid performance guarantees and unsupported claims.
4. Prepare customer onboarding and VIP instructions, but do not publish invitations or payment instructions until entitlement and support flows are ready.
5. Keep signal examples clearly labelled as illustrative/research until a separately approved publishing workflow exists.

### P1 — Isolated end-to-end staging (blocked by upstream gates)

Do not start this workstream until source policy, destination inventory, security, and transport gates have passed.

1. Create a separate staging Worker with separate credentials and bindings.
2. Use isolated Telegram test destinations only.
3. Test valid/malformed/missing-identity/unsupported/stale/wrong-environment/duplicate events and unauthorized senders.
4. Test all four routes, independent partial outcomes, and Persian/English structured-value parity.
5. Fault-test timeout, reset, malformed response, process termination, lease expiry, late response, and duplicate provider response.
6. Verify kill switch, rollback, and secret-safe observability.
7. Produce an evidence report tied to exact commit SHA and configuration version.

### P2 — Controlled release

1. Complete security and functional review.
2. Document environment configuration, migrations, backup/restore expectations, and rollback.
3. Verify secrets and least-privilege bindings.
4. Run pre-release checks against isolated resources.
5. Obtain explicit owner approval for each production change.
6. Deploy in a controlled window, then verify health and webhook behavior.
7. Keep a rollback path and post-deployment monitoring.

## 5. Separate strategy research track

The XAUUSD Strategy A research/Factory work remains a separate project and must not be coupled to NEXORA infrastructure releases.

- Preserve source-first rule resolution and the defined research-to-holdout workflow.
- No invented geometry, fill semantics, or execution rules.
- No canonical/live config changes without explicit approval.
- No automated production BUY/SELL decisions from AI.
- Keep the MT5 demo runner and its account/execution safeguards separate from NEXORA's Telegram product.

## 6. Immediate execution order

1. Finish PR #8 staging evidence: verify repository methods through a Remote D1 Worker binding after the total_changes correction; then retry after definite rejection, lease expiry to UNKNOWN, no reclaim from UNKNOWN, exact late-success reconciliation, and duplicate reconciliation.
2. Review PR #5 design closure against PR #6 implementation and PR #8 guards; keep all three Draft until the complete dependency and migration review passes.
3. Independently verify all four Telegram destinations and bot permissions using read-only inspection; record evidence privately.
4. Obtain owner source-policy decision and finish source-owned event identity/lifecycle mapping before any signal-publication staging.
5. Review PR #11's upstream audit and decide whether to reject as-is or authorize narrowly scoped selective reuse; run a separate dependency audit only if reuse remains under consideration.
6. Implement and test the agreed Cloudflare Access + internal NEXORA admin-auth contract in isolated code only.
7. Finalize VIP commercial policy before implementing billing or automated entitlement.
8. Prepare isolated Worker, webhook idempotency, scheduled delivery, monitoring, and rollback only after the above gates.
9. Continue bilingual public-channel polish; do not send invitations, payment instructions, or signal messages without separate approval.
10. Keep XAUUSD Strategy A research and MT5 runner work separate from NEXORA release operations.


## 7. Explicitly not authorized by this roadmap

- Production Worker deployment or replacement.
- Production D1 migrations or customer-data mutation.
- Telegram message sends, customer invitations, VIP activation, or payment collection.
- Automatic signal publication or automated account execution.
- MT5/strategy-engine integration into the NEXORA Worker.
