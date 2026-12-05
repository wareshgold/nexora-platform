# NEXORA Master Project Checklist

**Document status:** Living project control document  
**Last reviewed:** 2026-12-05  
**Repository:** `wareshgold/nexora-platform`  
**Scope:** NEXORA bilingual Telegram channel service, membership, signal-publication infrastructure, and controlled release  
**Production status:** NOT APPROVED — this checklist does not authorize production changes, Telegram publication, payment collection, D1 migration, Worker deployment, or SP2L integration.

## 1. Operating principles

1. Source meaning and owner-approved policy outrank convenience, presentation, or test results.
2. The four Telegram destinations are language/audience routes for one service, not independent strategy engines.
3. The publisher is a transport and presentation adapter. It must not generate, infer, repair, or approve BUY/SELL decisions or trade parameters.
4. Only source-confirmed fields may be published. Unresolved event identity, entry/fill, SL/TP, lifecycle, outcome, and aggregation semantics remain unresolved.
5. Research, Demo, and Real environments must remain explicitly separated. Demo/research activity must never be represented as live customer performance.
6. Telegram delivery is not exactly-once. Ambiguous outcomes remain non-sendable until evidence-based reconciliation.
7. AI may help research, engineering, validation, documentation, and translation of approved fields. It cannot create or authorize trading decisions.
8. No production Worker, webhook, D1 database, Telegram destination, Runner, or customer access state may be changed without a separate explicit approval.

## 2. Status vocabulary

- `DONE — EVIDENCED`: implementation or decision is present in the reviewed repository/source evidence.
- `PARTIAL`: a foundation exists, but required evidence, approval, or coverage is missing.
- `OPEN`: not completed or no evidence found.
- `BLOCKED`: cannot safely proceed until a named dependency is resolved.
- `DEFERRED`: intentionally postponed; not a current release blocker.
- `NOT AUTHORIZED`: explicitly outside current permission, even if technically possible.

A checkbox is not complete merely because a design document exists. Mark implementation complete only after the stated acceptance evidence is attached or linked.

## 3. Executive status

| Workstream | Current status | Main remaining gate |
|---|---|---|
| Brand and service positioning | PARTIAL | Final owner approval and visual identity |
| Four-channel inventory | BLOCKED | Verify all four numeric chat IDs, types, bot roles, and permissions |
| Public-channel launch content | PARTIAL | Review, approve, and publish explicitly |
| VIP content and membership policy | BLOCKED | Product, price, payment, renewal, refund, and access decisions |
| Bot and access-control platform | PARTIAL | Exact branch tests, security review, and isolated end-to-end checks |
| Signal Outbox | PARTIAL — isolated implementation | D1/Worker integration review and fault validation |
| Telegram response classifier | PARTIAL — isolated pure classifier/tests | Run exact branch tests and review response-evidence retention |
| Attempt Ledger / late success | BLOCKED | Design closure, synthetic tests, then separately reviewed migration |
| SP2L source mapping | BLOCKED | Owner-approved source scope and source-confirmed event semantics |
| Staging integration | OPEN / NOT AUTHORIZED YET | All source, security, destination, and delivery gates |
| Production release | NOT AUTHORIZED | Separate release review and explicit owner approval |

## 3A. Latest owner-reported channel updates — 2026-12-05

The following are owner-reported updates from the project conversation. They are recorded as reported progress, not as independently verified Telegram API evidence.

- [x] Owner reports the same NEXORA logo/profile image is set on all four channels; visual rendering/crop remains unverified.
- [x] Owner reports the Persian and English public channels each received the six-post introductory content sequence, in matching order.
- [x] Owner reports the English channel text was updated and pinned. Exact pinned-message state and both channel descriptions still require direct inspection.
- [ ] Independently verify the exact public channel usernames, numeric chat IDs, channel types, bot membership, administrator roles, and posting permissions.
- [ ] Inspect both public channels to confirm the six posts, language parity, links, formatting, and pinned-message state.
- [ ] Capture timestamped, redacted evidence for each of the four destinations.

These owner reports do not close the four-channel inventory gate and do not authorize customer acquisition, VIP invitations, signal publication, payment collection, Worker deployment, or production changes.

## 3B. Repository and infrastructure audit — 2026-12-05

Read-only review of the merged base branch `feature/security-p0-20261203` and its post-merge CI evidence:

- PR #1, `feat/telegram-vip-channel-foundation-20261205`, is CLOSED and MERGED. Merge commit: `fb2cd0cb4ad718bd35fca16bccf2cdae0e51c21d3c9201626aeb20ecd12b9357`.
- PR #2, `feat/isolated-telegram-access-diagnostics-20261205`, is CLOSED and MERGED. Merge commit: `6ce2d92e7e50f6a384d205213cef8cc4f09556d326b439c98432de0d86b7564e`.
- Post-merge CI for the merged base completed successfully on the latest inspected commit: 14 security test files + 11 signal test files = 25 files; 210 passed, 0 failed, 0 skipped (Node.js 22). This is synthetic/local test evidence, not Telegram or Cloudflare integration evidence.
- The CI workflow now targets the actual PR base `feature/security-p0-20261203`, includes both `tests/security` and `tests/signals`, and runs on the merged base and approved validation branches.
- The merged diagnostics Worker was initially limited to the two VIP destinations. It used mocked Telegram responses and synthetic IDs; it did not prove access for the production bot or actual channels.
- The outbox concurrency tests use a local `node:sqlite` D1-like adapter. This is synthetic concurrency evidence, not proof of Cloudflare D1 production transaction/batch semantics.
- The late-success Attempt Ledger remains a design proposal; no production reconciliation implementation or applied migration is evidenced.
- The Telegram response classifier remains a pure local classifier with synthetic fixtures; it does not send Telegram messages or persist provider delivery evidence.
- PR #4, `feat/four-channel-readonly-diagnostics-20261205`, is OPEN as a draft against `feature/security-p0-20261203`. Its latest reviewed CI run succeeded: 14 security test files + 11 signal test files = 25 files; 211 passed, 0 failed, 0 skipped (Node.js 22). The exact current-head run is linked in the PR description. Tests are mocked and do not verify real channel IDs or production bot access.

**Required next engineering gates:** review and validate the four-destination diagnostics PR; run CI on its exact head; verify destination IDs and bot access only through an explicitly approved isolated environment; separately review Cloudflare D1 semantics and the Attempt Ledger design.

**Safety result:** no Worker was deployed, no webhook or Secret was changed, no Telegram API call or message was made, no migration was applied, and Production was not modified.

## 4. Workstream A — Brand, product, and service definition

### Completed / evidenced foundations
- [x] Working brand name: NEXORA.
- [x] Positioning direction: institutional credibility, advanced financial technology, professional, minimal, precise, transparent.
- [x] Public and VIP service layers defined at a conceptual level.
- [x] Persian and English are the initial supported languages.
- [x] Public-facing material must not disclose internal strategy/project names.
- [x] Owner reports that the same NEXORA logo/profile image has been set on all four channels (2026-12-05); visual rendering and circular crop have not been independently verified.

### Open
- [ ] Owner-approve final brand description and public claims.
- [x] Owner decision: initial rollout focuses on the two public channels; Persian and English channels must be structurally and editorially equivalent, differing only by language and RTL/LTR layout. Recorded 2026-12-05.
- [ ] Approve the final product/service names for Public and VIP.
- [ ] Approve risk disclosures and prohibited marketing claims.
- [ ] Decide whether performance reporting is included at launch; if yes, define source, period, sample size, costs, methodology, and limitations.
- [ ] Later: approve logo, channel avatars, and complete visual identity. **DEFERRED**.

**Acceptance evidence:** approved brand/content decision record; no unsupported performance or profit claims.

## 5. Workstream B — Telegram destination inventory and access

The repository operations matrix intentionally uses unverified placeholders. Do not treat remembered usernames, screenshots, or an earlier informal check as a complete four-destination verification.

| Destination key | Language | Audience | Username | Numeric chat ID | Type | Bot admin + post permission | Status |
|---|---|---|---|---|---|---|---|
| `PUBLIC_FA` | Persian | Public | UNVERIFIED in repository inventory | UNVERIFIED | UNVERIFIED | UNVERIFIED | OPEN |
| `VIP_FA` | Persian | VIP | UNVERIFIED in repository inventory | UNVERIFIED | UNVERIFIED | UNVERIFIED | OPEN |
| `PUBLIC_EN` | English | Public | UNVERIFIED in repository inventory | UNVERIFIED | UNVERIFIED | UNVERIFIED | OPEN |
| `VIP_EN` | English | VIP | UNVERIFIED in repository inventory | UNVERIFIED | UNVERIFIED | UNVERIFIED | OPEN |

### Required tasks
- [ ] Confirm the official bot identity and username against the owner-controlled bot configuration.
- [ ] Verify each channel's exact username and numeric chat ID using read-only Telegram inspection.
- [ ] Verify channel type (public/private) and language/audience mapping.
- [ ] Verify bot membership, administrator status, and exact send permissions for each destination.
- [ ] Verify whether media posting is required and permitted.
- [ ] Define invite-link ownership and revocation procedure for private VIP destinations.
- [ ] Create or identify isolated test destinations; never use customer channels for synthetic tests.
- [ ] Store IDs and operational evidence only in an access-restricted operations inventory if considered sensitive; never store bot tokens, webhook secrets, private invite links, or customer data in this repository.
- [ ] Record verifier, timestamp, method, and evidence reference for every destination.

**Acceptance gate:** all four destinations independently verified; no chat ID inferred from a username; no production post performed as part of verification.

## 6. Workstream C — Public-channel readiness and content

### Existing repository foundations
- [x] Bilingual public launch pack exists: `docs/content/BILINGUAL_PUBLIC_CHANNEL_LAUNCH_PACK.md`.
- [x] VIP signal templates exist: `docs/content/VIP_SIGNAL_MESSAGE_TEMPLATES.md`.
- [x] VIP value proposition and FAQ exist: `docs/content/VIP_VALUE_PROPOSITION_AND_FAQ.md`.
- [x] Channel routing and publishing principles exist: `docs/operations/TELEGRAM_CHANNEL_OPERATIONS_MATRIX.md`.

### Remaining
- [x] Owner reviewed and approved the six-post Persian public introductory sequence in conversation on 2026-12-05; Telegram publication is owner-reported, not independently verified.
- [x] Owner reviewed and approved the six-post English public introductory sequence in conversation on 2026-12-05; Telegram publication is owner-reported, not independently verified.
- [ ] Finalize both public channel descriptions and usernames.
- [x] Draft matched public channel descriptions and pinned welcome posts in `docs/content/NEXORA_PUBLIC_CHANNEL_BRANDING_AND_SETUP.md`.
- [ ] Verify the recorded public usernames in Telegram before publishing or sharing links.
- [ ] Independently inspect and record the pinned welcome message in each public channel; owner reports English channel text was updated and pinned, but exact Telegram state has not been inspected.
- [ ] Prepare service explanation, risk notice, FAQ, and VIP call-to-action.
- [ ] Prepare a modest public content calendar and assign an owner.
- [ ] Verify Persian RTL rendering, punctuation, numerals, links, and line breaks in Telegram clients.
- [ ] Verify English typography, links, and layout.
- [x] Define the parity rule: same topics, sequence, cadence, claims, disclaimers, and service boundaries; only language and RTL/LTR layout differ.
- [ ] Confirm that both language variants have equivalent claims and service terms.
- [ ] Publish only after explicit approval of the exact final text and destination.

**Acceptance gate:** approved copy, verified destinations, equivalent language claims, and explicit publication approval.

## 7. Workstream D — VIP membership, payment, and entitlement

### Current state
Design exists in the channel operations matrix, but commercial and policy decisions remain open. No billing or automatic invite issuance is authorized.

### Owner decisions required
- [ ] Final VIP product names and included service.
- [ ] Price and currency for each product.
- [ ] Subscription duration and start-time rule.
- [ ] Payment provider and trusted payment confirmation mechanism.
- [ ] Renewal behavior (manual or automatic).
- [ ] Cancellation effective time.
- [ ] Refund and chargeback policy.
- [ ] Grace period and failed-renewal behavior.
- [ ] Trial policy, if any.
- [ ] Whether Persian/English channel access is one entitlement or separate entitlements.
- [ ] Manual suspension and reinstatement policy.
- [ ] Customer support and dispute process.

### Engineering after decisions
- [ ] Define entitlement data model and immutable audit events.
- [ ] Verify payment callbacks cryptographically and idempotently.
- [ ] Never accept screenshots or user-supplied Telegram usernames as proof of payment.
- [ ] Implement least-privilege invite issuance or join-request approval.
- [ ] Implement expiry, revoke, refund, chargeback, and manual suspension.
- [ ] Test duplicate callbacks, delayed callbacks, replay, and concurrent grant/revoke.
- [ ] Avoid collecting broker credentials, payment-card details, or unnecessary personal data.

**Acceptance gate:** signed-off commercial policy plus isolated tests for grant, expiry, revoke, refund, replay, and audit. Do not collect real payments before explicit approval.

## 8. Workstream E — Platform security and bot foundation

### Existing foundations
- [x] Dedicated Telegram/VIP engineering branch was created.
- [x] Separate access-diagnostics work was prepared.
- [x] Diagnostic scope includes bot identity and chat/member permission checks.
- [x] Security and production-protection principles are documented.

### Remaining
- [ ] Fetch the exact intended branch into the local review worktree.
- [ ] Confirm the current PR head/base branches and commit SHAs; do not rely on an earlier branch summary.
- [ ] Run the complete Node security suite against the exact current commit.
- [ ] Review all P0 security findings and implementation notes.
- [ ] Verify secret handling, environment separation, webhook authentication, machine-to-machine authentication, rate limiting, payload size limits, and audit logging.
- [x] Review diagnostic Worker source boundary: only getMe/getChat/getChatMember; no send or mutation method is present. This is source/test review, not a deployed-environment test.
- [ ] Verify deployment configuration and bindings in an isolated environment only.
- [x] Review merged-base CI status: successful, 25 test files, 210 passed, 0 failed, 0 skipped. The new four-destination branch still requires its own CI run.

**Acceptance gate:** exact-commit test report, security review, no secrets in repository/logs, and confirmed production isolation.

## 9. Workstream F — Signal publication transport

### Existing foundations
- [x] Signal publication boundary documented in `docs/signals/SIGNAL_PUBLICATION_CONTRACT.md`.
- [x] Isolated D1 Outbox repository and migration proposal exist.
- [x] Destination allowlist is defined: `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, `VIP_EN`.
- [x] Per-destination delivery state and idempotency are implemented in isolated code.
- [x] Concurrency/partial-destination tests are documented.
- [x] Telegram send-response evidence contract reviewed and documented.
- [x] Pure synthetic Telegram response classifier and fixture/test files are identified in the attempt-ledger design.

### Remaining
- [ ] Run the exact response-classifier test file locally on the intended branch HEAD.
- [x] Run all signal/outbox tests in merged-base CI on commit `6ce2d92e7e50f6a384d205213cef8cc4f09556d326b439c98432de0d86b7564e`: 11 signal test files included in 25 total; 210 passed, 0 failed, 0 skipped. This does not validate production D1 semantics.
- [ ] Review the complete response classifier against the official Telegram contract.
- [ ] Validate `ok=true`, positive integer `message_id`, exact `chat.id`, expected `chat.type`, valid positive `date`, and attempt-context binding.
- [ ] Reject `message_id=0` for ordinary immediate publication.
- [ ] Use composite Telegram message identity `(chat_id, message_id)`.
- [ ] Keep definite rejection, retryability, ambiguity, and quarantine as separate classifications.
- [ ] Define bounded, redacted, durable response-evidence retention; a digest alone is not independently inspectable evidence.
- [ ] Review D1 batch/transaction semantics and conditional update behavior against the actual Cloudflare D1 environment.
- [ ] Test partial destination success and prove one destination cannot rewrite another destination's state.
- [ ] Test provider acceptance followed by local persistence failure; document duplicate-delivery risk.
- [ ] Keep `UNKNOWN` non-sendable. No generic retry or automatic resend from `UNKNOWN`.
- [ ] Verify kill switch, operational alerting, retention, and rollback design.

**Acceptance gate:** deterministic tests pass; evidence is durable and bounded; no unreviewed retry; isolated D1 behavior is demonstrated. This does not authorize production integration.

## 10. Workstream G — Attempt Ledger and late Telegram success

### Current state
- [x] Failure mode documented: after a sending lease expires to `UNKNOWN`, ordinary `markSent` must reject the stale lease.
- [x] Immutable attempt-ledger design proposal exists in `docs/signals/NEXORA_LATE_SUCCESS_ATTEMPT_LEDGER_DESIGN.md`.
- [x] Correlation constraint documented: Telegram does not echo NEXORA's `attempt_id`; correlation must come from the exact in-flight worker context and durable internal evidence.
- [x] Telegram message identity is chat-scoped, not globally unique.
- [ ] Review the complete response evidence contract and attempt-ledger design together.
- [ ] Close evidence retention/redaction decision.
- [ ] Close operator identity and authorization for manual reconciliation.
- [ ] Close D1 atomic transaction and conflict-handling design.
- [ ] Build synthetic fixtures for valid, wrong-attempt, wrong-delivery, wrong-destination, stale, superseded, duplicate, and conflicting late responses.
- [ ] Test late response racing lease expiry; exactly one safe conditional outcome must commit.
- [ ] Test that reconciliation never calls Telegram and never returns a sendable state.
- [ ] Only after design/test review, prepare a new separately versioned migration proposal.
- [ ] Review migration independently; do not modify an already shared migration in place.
- [ ] Apply to an isolated disposable D1 database only after explicit authorization.

**Acceptance gate:** all reconciliation tests pass; evidence and actor audit are durable; conflicting evidence quarantines; no automatic resend. Migration remains unapplied to production.

## 11. Workstream H — SP2L source admission and event semantics

### Existing evidence
- [x] Read-only V3.1 source audit exists: `docs/signals/SP2L_V31_SOURCE_EVENT_AUDIT.md`.
- [x] The audit distinguishes `CANDIDATE`, `ORDER_ATTEMPT`, `ORDER_RESULT`, `TELEGRAM_SIGNAL`, `PENDING_ORDER_LIFECYCLE`, `TELEGRAM_DEAL_LIFECYCLE`, and `POSITION_LIFECYCLE`.
- [x] The existing deal-notification outbox is explicitly not a new-signal producer.
- [x] The existing formatter's static `TP (1R)` label conflicts with the inspected V3.1 `TP_R=4.0` configuration; the existing customer-facing message must not be reused.
- [x] The inspected V3.1 runner is Demo/research and is not approved as a live customer signal source.

### Owner decisions and source evidence still required
- [ ] Explicitly choose the initial scope: clearly labelled Demo/research notices only, or wait for a separately approved live source.
- [ ] Approve the exact source component and immutable source version.
- [ ] Identify a source-owned immutable event ID and prove uniqueness/retention; do not assume a deal ticket, order ticket, timestamp, or current signal key is sufficient.
- [ ] Approve event classes eligible for publication.
- [ ] Define whether a customer signal is emitted before pending-order registration, after verified registration, or under another source-confirmed rule.
- [ ] Confirm direction, entry, SL, TP, symbol, timestamp, and risk-field meanings from source code and immutable event examples.
- [ ] Resolve pending, filled, partial fill, multiple deals, cancellation, expiry, close, and outcome semantics.
- [ ] Resolve lifecycle correlation across order, deal, and position records.
- [ ] Define how conflicting or missing metadata fails closed.
- [ ] Define environment provenance and prevent Demo/research records from entering a Real route.
- [ ] Approve public vs VIP event routing.
- [ ] Approve customer-facing lifecycle wording.
- [ ] Define exact machine schema and version only after source mapping is evidenced.
- [ ] Create synthetic source fixtures from approved field semantics.
- [ ] Verify Persian/English variants preserve identical structured values and event identity.

**Acceptance gate:** owner-approved source and event mapping, supported by source references and immutable fixtures. No inferred trading semantics. No AI-generated or AI-approved trade decisions.

## 12. Workstream I — Isolated end-to-end staging

This workstream begins only after the source, destination, security, and transport gates above pass.

- [ ] Create a separate staging Worker/environment with separate credentials and bindings.
- [ ] Use isolated test Telegram destinations only.
- [ ] Keep production webhook, Worker, D1, bot token, and channel membership unchanged.
- [ ] Test valid event, malformed event, missing identity, unsupported event, stale timestamp, wrong environment, duplicate event, unknown destination, and unauthorized sender.
- [ ] Test all four destination routes and independent partial outcomes.
- [ ] Test Persian/English value parity and RTL rendering.
- [ ] Test timeout, connection reset, malformed response, process termination, lease expiry, late response, and duplicate provider response.
- [ ] Test kill switch and rollback.
- [ ] Test observability without logging tokens, secrets, private message content, or unnecessary personal data.
- [ ] Produce a staging evidence report tied to exact commit SHA and configuration version.

**Acceptance gate:** repeatable isolated end-to-end test report; no production side effects; explicit owner review.

## 13. Workstream J — Production readiness and release

All items below require separate explicit authorization. Completing earlier work does not imply permission to release.

- [ ] Final architecture and threat-model review.
- [ ] Exact production source and event policy approval.
- [ ] Four destination inventory and permission evidence accepted.
- [ ] Membership and payment policy approved, if billing is in scope.
- [ ] Migration review and backup/restore plan accepted.
- [ ] Production Worker change reviewed separately.
- [ ] Secrets and access rotation plan verified.
- [ ] Monitoring, alerting, on-call ownership, and incident procedure approved.
- [ ] Kill switch and rollback rehearsed.
- [ ] Customer-facing content and risk disclosure approved.
- [ ] Release scope, canary audience, and stop conditions documented.
- [ ] Explicit production deployment approval.
- [ ] Explicit first-publication approval.
- [ ] Post-release reconciliation and delivery audit reviewed.

**Release rule:** no production deployment, payment collection, invitation, or signal publication until its own explicit approval is recorded.

## 14. Immediate next actions — ordered

1. **Reconcile repository state:** confirm current PRs, branch heads, base branch, and exact commit SHAs; fetch the intended branch locally.
2. **Channel inventory:** verify all four Telegram destinations and bot permissions using read-only checks; record evidence privately.
3. **Run synthetic tests:** run the Telegram response classifier, Outbox repository, concurrency, and security suites against the same exact branch commit.
4. **Close Attempt Ledger design:** settle evidence retention, actor authorization, D1 transaction behavior, and race/conflict fixtures before proposing migration.
5. **Source-policy decision:** owner chooses Demo/research notices only or no trading-event publication until an approved live source exists.
6. **Content review:** approve bilingual public launch copy and VIP sample templates; keep all samples explicitly non-actionable until source approval.
7. **Membership decisions:** settle VIP commercial terms before billing or automatic access work.

Do not start staging integration merely because the checklist or local tests are complete. Re-check every dependency and obtain explicit authorization.

## 15. Decision and evidence log

Append decisions here with date, decision owner, rationale, evidence links, and scope. Do not silently convert an unresolved item into a canonical rule.

| Date | Decision / evidence | Owner | Status |
|---|---|---|---|
| 2026-12-05 | Official Telegram send-response evidence contract documented; pure isolated classifier and synthetic tests identified in design record | Project record | EVIDENCED IN BRANCH |
| 2026-12-05 | Immutable attempt-ledger and late-success reconciliation design documented; implementation and migration remain separate gates | Project record | DESIGN ONLY |
| 2026-12-05 | V3.1 source audit identifies Demo/research provenance and blocks treating deal lifecycle as a new signal | Project record | READ-ONLY AUDIT |
| 2026-12-05 | Four destination operations matrix retains unverified placeholders pending numeric ID and permission evidence | Project record | OPEN |
| 2026-12-05 | Initial rollout limited to Persian and English public channels; both must be identical in structure and information except language/RTL-LTR layout | Owner decision | APPROVED SCOPE |
| 2026-12-05 | Matched public channel branding/setup specification and bilingual description/pinned-post drafts created; not published | Engineering documentation | DRAFT READY |

## 16. Related source documents

- `docs/operations/TELEGRAM_CHANNEL_OPERATIONS_MATRIX.md`
- `docs/operations/TWO_DAY_EXECUTION_PLAN_2026-12-05.md`
- `docs/content/BILINGUAL_PUBLIC_CHANNEL_LAUNCH_PACK.md`
- `docs/content/NEXORA_PUBLIC_CHANNEL_BRANDING_AND_SETUP.md`
- `docs/content/VIP_SIGNAL_MESSAGE_TEMPLATES.md`
- `docs/content/VIP_VALUE_PROPOSITION_AND_FAQ.md`
- `docs/signals/SIGNAL_PUBLICATION_CONTRACT.md`
- `docs/signals/NEXORA_TELEGRAM_SEND_RESPONSE_EVIDENCE_CONTRACT.md`
- `docs/signals/NEXORA_LATE_SUCCESS_ATTEMPT_LEDGER_DESIGN.md`
- `docs/signals/NEXORA_ISOLATED_OUTBOX_RECOVERY_PROTOCOL.md`
- `docs/signals/SP2L_V31_SOURCE_EVENT_AUDIT.md`

---
**Final status:** NEXORA has a documented bilingual channel/service foundation and isolated publication-engineering components. It is not production-ready. The immediate critical path is verified destination inventory → exact-commit synthetic/security validation → Attempt Ledger design closure → source-policy approval → isolated staging → separate production authorization.
