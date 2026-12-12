# NEXORA — Post-PR #36 Integration Readiness Audit

**Audit type:** read-only architecture, integration, and test-evidence audit
**Date:** 2026-12-12
**Repository:** `wareshgold/nexora-platform`
**Baseline:** `research/v31-persisted-signal-projection-20261212` (PR #36 HEAD)
**Baseline SHA:** `5ad8675d322903802efb90a89cd901fd4e9532b72b88b9218811b78669a56dfb`
**Audit worktree:** `F:/NEXORA/nexora-platform-post-pr36-audit-20261212`
**Audit branch:** `research/post-pr36-integration-audit-20261212`
**Production status:** NOT APPROVED. This audit authorizes no deployment, migration, Telegram send, or Runner connection.

---

## 1. Executive summary

The baseline is a large, carefully written research stack. It contains strong primitives: atomic Runner ingestion with durable receipts, immutable evidence tables, a delivery attempt ledger with state-transition triggers, a human-approval ledger, and a strict Telegram response classifier. The safety engineering is unusually consistent: every ambiguous network outcome becomes `UNKNOWN`, never an automatic resend.

The stack is not an end-to-end product. It is a set of validated parts that are **not wired together**. Three concrete breaks were verified in code:

1. The V3.1 persisted signal projection is **read-only and ephemeral**. It returns `publicationAuthorized: false` and never creates `signal_publication_events` or delivery rows (`src/reporting/d1-v31-persisted-signal-projection.mjs:65`).
2. Nothing in production code creates publication reservations. `reserveSignal()` is called only by an isolated diagnostic worker (`src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs:64`).
3. There is **no scheduled or cron entry point**. `createNexoraWorker` exposes only `fetch`, and no `wrangler*.toml` defines `crons`. Outbox delivery runs only when an owner calls the admin route by hand.

In addition, no user interface exists (no HTML/JS/CSS files in the repository), and the CI workflow that runs the test suite does not include the baseline branch in its triggers, so test evidence for PR #36 cannot be produced by the current workflow configuration.

Local test evidence: **616 Node tests pass, 0 fail** on Node v26.13.1. Python: 69 tests, **65 pass, 4 error** on local Windows/Python 3.13 — the 4 errors come from a local TLS/SSL context failure in `urllib`, not from assertion logic. Local-D1/Wrangler integration stages were **not run** in this audit.

---

## 2. Verified repository baseline

| Item | Verified value | Evidence |
|---|---|---|
| Main repository | `F:/NEXORA/nexora-platform` | `git rev-parse --show-toplevel` |
| Branch / HEAD | `develop` @ `915ad67` | `git log --oneline -1` |
| Working tree | clean (no local modifications) | `git status --short` empty |
| Remote | `origin` = private GitHub repo | `git fetch origin --prune` succeeded |
| Baseline ref | `origin/research/v31-persisted-signal-projection-20261212` @ `5ad8675` | `git rev-parse` |
| File count at baseline | 284 tracked files | worktree listing |
| Source modules | 60 files under `src/`, 8,338 lines | `wc -l src/**/*.mjs` |
| Migrations | 13 files, 1,172 lines | `db/migrations/` |
| Workspaces | 16 worktrees under `F:/NEXORA` (15 pre-existing + this audit) | `git worktree list` |
| Node / Python local | Node v26.13.1 / Python 3.13.17 | `node --version`, `python --version` |
| CI pins | Node 22, Python 3.11, `wrangler@4.171.0` | `.github/workflows/*.yml` |

`develop` is still an almost-empty shell: `.gitignore`, `README.md`, `SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/DEVELOPMENT_PLAN.md`. No merge commit exists on `develop`. Everything below exists only on the research chain.

No existing worktree was modified. No branch, tag, or ref was deleted or rewritten.

---

## 3. PR dependency graph

PR metadata (base branch, review state, checks) is **UNKNOWN**: the repository is private, no GitHub token was available, and the pulls page returns 404 without auth. The graph below is therefore derived from commit ancestry (`git merge-base --is-ancestor`), not from PR records.

```
develop (915ad67)
  └─ research/v31-runner-signal-adapter-20261209          1945e7e
       └─ research/v31-runner-live-relay-contract-20261209 5b11357
            └─ research/v31-runner-relay-jsonl-core-20261209 ed2cf7f
                 └─ research/v31-relay-ack-recovery-20261209 c358d6e
                      └─ research/v31-atomic-ingest-receipts-20261212 66eb62f
                           └─ research/v31-persisted-signal-projection-20261212 5ad8675  ← baseline
```

The six tips form a strict linear chain: each tip is an ancestor of the next. Five of the six branches are ancestors of the baseline; no branch tip is outside it.

| Claim | Status |
|---|---|
| Tips #31–#36 form a valid dependency chain | **VERIFIED** (ancestry matrix, 6x6) |
| PR bases are configured correctly | **UNKNOWN** (needs GitHub API) |
| PR numbers map to the branch order above | **UNKNOWN** — the numbering is not in the commits |
| Any PR is approved or merged | **NOT VERIFIED — assume none are.** PR #25–#27 are documented as Draft/unmerged in `docs/operations/NEXORA_INFRASTRUCTURE_STATUS_SNAPSHOT_20261209.md` |
| Additional remote work not in the baseline | **YES** — see next section |

### Work outside the baseline

49 remote branches exist. Branches not contained in the baseline include `research/upstream-quant-stack-audit-20261212` (`29232ec`, one 246-line document), `research/gold-report-*`, `research/mt5-*`, and the PR #25–#27 admin/outbox chain (`research/telegram-outbox-delivery-adapter-2026*`, `research/durable-publication-authorization-*`, `research/admin-publication-approval-*`).

Some of that work is already inside the baseline through earlier merges (the outbox, attempt ledger, and approval modules are present), but this audit did **not** diff each outside branch against the baseline. Marked **UNKNOWN** for those branches.

---

## 4. End-to-end architecture map

### 4.1 Actual traced flow

```
[1] SP2L V3.1 Runner JSONL export            (external, real system — NOT connected here)
        │
[2] Local collection / relay core            scripts/reporting/v31_runner_jsonl_relay_core.py
        │   parse_jsonl_chunk, build_atomic_batch_payload, checkpoint_after_atomic_complete_ack
        │   NO HTTP transport in this module
        ▼
[3] HTTPS POST (transport owner: UNKNOWN)    header X-NEXORA-Payload-SHA256 required
        │
[4] Worker route                             POST /admin/api/reporting/runner-source/atomic-ingest
        │   src/reporting/atomic-runner-ingestion-admin-route.mjs
        │   Cloudflare Access JWT + NEXORA session + CSRF + role check
        │   digest header, 2 MiB body cap, 1..500 records
        ▼
[5] Service validation                       src/reporting/atomic-runner-ingestion-service.mjs
        │   ingestAtomicRunnerBatch -> receipt reconciliation check
        ▼
[6] Atomic D1 batch                          src/reporting/d1-atomic-runner-ingest-repository.mjs
        │   tables: runner_source_record_evidence, runner_source_record_quarantine,
        │           runner_ingest_batch_receipts, runner_ingest_batch_conflicts,
        │           runner_source_record_conflicts, runner_ingest_projection_batch_staging
        │   triggers enforce receipt completeness and immutability
        ▼
[7] Read-only projection (separate call)     src/reporting/d1-v31-persisted-signal-projection.mjs
        │   projectV31SignalCandidatesFromCommittedBatch()
        │   verifies receipt, byte ranges, SHA-256 of each record
        │   -> adaptV31RunnerSignalCandidates() (src/signals/v31-runner-signal-adapter.mjs)
        │   OUTPUT: publicationAuthorized:false, publishNotification:false
        │   NO route, NO persistence of candidates
        ▼
    ┌───────────────── BROKEN EDGE ─────────────────┐
    │ nothing converts a projected candidate into   │
    │ signal_publication_events / deliveries        │
    └───────────────────────────────────────────────┘
        ▼
[8] Outbox reservation                       unavailable outside diagnostics
        │   D1SignalOutboxRepository.reserveSignal() — called only by
        │   src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs
        ▼
[9] Preview                                  GET /admin/api/signals/outbox/candidate  (owner)
[10] Approval                                POST /admin/api/signals/outbox/authorize (owner)
        │   phrase "APPROVE EXACT PUBLICATION" + candidate fingerprint + expiry
        │   -> signal_publication_authorizations (UNIQUE per delivery) + audit
        ▼
[11] Delivery (manual invocation only)       POST /admin/api/signals/outbox/deliver
        │   claimAuthorizedDelivery() requires ACTIVE authorization in one SQL statement
        │   POST https://api.telegram.org/bot<token>/sendMessage
        ▼
[12] Response evidence                       classifyTelegramSendResponse()
        │   ok:true + chat id + chat type + message id required
        │   -> markSent / markFailed / markUnknown / quarantineUnknown
        │   attempts ledger triggers: append-only audit, identity immutability
        ▼
[13] Reconciliation                          reconcileLateSuccess() exists
        │   NO job, route, or cron calls it
        ▼
[14] Reporting / analytics                   gold report renderers + receipts exist
            NOT connected to the signal pipeline
```

### 4.2 Stage-by-stage status

| # | Stage | Source | Status | Tested how |
|---|---|---|---|---|
| 1 | Runner JSONL production | external SP2L V3.1 | **NOT CONNECTED** (correctly out of scope) | none |
| 2 | Parsing / batching / checkpoint | `scripts/reporting/v31_runner_jsonl_relay_core.py` | **IMPLEMENTED** | Python unit tests, synthetic |
| 2b | HTTP transport of V3.1 batches | not found in repo | **MISSING / UNKNOWN owner** | — |
| 3 | Digest header contract | `atomic-runner-ingestion-admin-route.mjs:56-62` | **IMPLEMENTED** | Node tests |
| 4 | Auth + role + CSRF gate | `admin-authorization-middleware.mjs` | **IMPLEMENTED** | Node tests with injected verifier |
| 5 | Receipt reconciliation | `atomic-runner-ingestion-service.mjs` | **IMPLEMENTED** | Node tests |
| 6 | Atomic D1 ingest | `d1-atomic-runner-ingest-repository.mjs` | **IMPLEMENTED** | `node:sqlite` + CI local D1 |
| 7 | Signal projection | `d1-v31-persisted-signal-projection.mjs` | **PARTIAL — read-only, unrouted** | `node:sqlite` tests |
| 8 | Candidate → outbox creation | — | **MISSING** | — |
| 9 | Candidate preview | `publication-approval-admin-route.mjs` | **IMPLEMENTED** | `node:sqlite` tests |
| 10 | Owner approval | same file | **IMPLEMENTED** | `node:sqlite` tests |
| 11 | Telegram send | `telegram-outbox-delivery-adapter.mjs:131` | **IMPLEMENTED (never invoked in a real environment)** | synthetic `fetchImpl` only |
| 12 | Response evidence | `telegram-send-response-evidence.mjs` | **IMPLEMENTED** | synthetic fixtures |
| 13 | Late-success reconciliation | `D1SignalOutboxRepository.reconcileLateSuccess` | **IMPLEMENTED, NO CALLER JOB** | `node:sqlite` tests |
| 14 | Reporting/analytics | `src/reporting/gold-*` | **PARTIAL** — separate pipeline, not linked | `node:sqlite` + renderer tests |

---

## 5. Implemented vs missing components

### Implemented and defensible

- **Atomic ingestion with durable receipts.** Byte ranges, per-record SHA-256, batch receipts, conflict rows, and a staging table whose trigger aborts a receipt whose projection counters do not reconcile (`db/migrations/0012_...sql`).
- **Source namespace isolation.** Every receipt and record is bound to `server_namespace` + `account_fingerprint` + `source_identity` + `batch_id`.
- **Immutable evidence.** Append-only audit triggers, no-update/no-delete triggers on evidence tables (`0005`, `0007`, `0008`, `0010`, `0011`).
- **Delivery attempt ledger.** `signal_publication_attempts` with five explicit outcomes and transition guards; message identity unique per `(chat_id, message_id)`.
- **Human approval ledger.** Approval evidence stored as full JSON plus digest; immutable through a trigger (`0011`).
- **Telegram response classification.** Rejects envelope contradictions, `ok:false`, missing message identity, chat id or chat type mismatch.
- **Late-success reconciliation guard.** Requires the exact attempt id, invocation id and `UNKNOWN` attempt state.

### Missing or disconnected

| Component | Reality |
|---|---|
| Candidate lifecycle | No candidate table and no persisted candidate state. Projection output is ephemeral and discarded. |
| Publication reservation in production | `reserveSignal()` has no production caller. |
| Pipeline orchestrator | No module chains ingest → project → reserve → approve → deliver. |
| Scheduled execution | No `scheduled` export in the Worker, no `crons` in any Wrangler config. |
| Reconciliation job | `reconcileLateSuccess()` and `expireSendingLeasesToUnknown()` have no caller. |
| Admin UI | No HTML/CSS/JS/TSX anywhere. Admin interaction is JSON API only. |
| Telegram bot command handling | Webhook stores and dedupes updates, but `dispatchTelegramUpdate` is a required injected callback with no implementation in the repo. |
| Four-channel configuration | Renderers and destination keys exist; real numeric chat IDs are not in the repository (correct), and `docs/operations/NEXORA_MASTER_PROJECT_CHECKLIST.md` still marks the four-channel inventory **BLOCKED**. |
| Customer/VIP membership, payments | Tables `principals`, `subscriptions`, `support_cases` exist from `0001`; no Telegram-side access enforcement or payment flow was found. |

---

## 6. Telegram integration readiness

| Aspect | Finding | Evidence |
|---|---|---|
| Persian public / VIP, English public / VIP | Destination keys `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, `VIP_EN`; **no numeric chat IDs in repo** | `telegram-outbox-delivery-adapter.mjs:5-10` |
| Chat ID validation | Must parse as a negative safe integer (`channel` ids) | `parseChatId` |
| Message formatting | Persian and English renderers exist, incl. RR projections and daily/weekly reports | `persian-gold-message-renderer.mjs`, `english-gold-message-renderer.mjs` |
| Localization routing | `renderGoldMessage({locale, messageType})` dispatch exists | `gold-message-renderer.mjs:41` |
| `ok:true` validation | Required; contradictory HTTP/envelope pairs become `AMBIGUOUS` | `telegram-send-response-evidence.mjs` |
| Exact chat ID + message ID evidence | Both required and persisted; chat type must equal `channel` | same file, `markSent` |
| Duplicate prevention | Deterministic idempotency key `nexora-delivery-v1:<sha256>`; `UNIQUE(idempotency_key)`; unique `(signal_id, destination_key)` | `delivery-idempotency-key.mjs`, `0004` |
| Retry | Only `telegram_rate_limited` becomes `FAILED_RETRYABLE`, with delay and attempt cap; everything else terminal or `UNKNOWN` | `d1-signal-outbox-repository.mjs` `markFailed` |
| Timeout handling | No explicit timeout is set on `fetch`. A hung fetch holds the lease; a catch maps to `UNKNOWN` | `telegram-outbox-delivery-adapter.mjs:126-140` |
| Late-success reconciliation | Implemented, never scheduled | `reconcileLateSuccess` |
| Outbox / attempt ledger consistency | Enforced by triggers, not only by code | `0005` triggers |
| Human approval required | `claimAuthorizedDelivery` requires an `ACTIVE` authorization in the same statement as the claim | `d1-signal-outbox-repository.mjs` |
| Publish without approval | No such path found | verified by reading claim + route |

Readiness level:

1. **Implemented:** classification, evidence persistence, approval-gated claim, attempt ledger.
2. **Tested with synthetic Telegram responses:** yes — `tests/signals/telegram-outbox-delivery-adapter.test.mjs`, `telegram-send-response-evidence.test.mjs`.
3. **Tested against the real Telegram API:** **NO.** No test or script in this branch sends to Telegram; the only real-API code is a read-only diagnostic (`src/diagnostics/telegram-access-handler.mjs`), and it was not run in this audit.
4. **Not implemented:** automatic retry loop, reconciliation scheduler, real chat ID provisioning, bot command handlers.

> Note: `parseChatId` requires a negative id and a `channel` type. A group or supergroup delivery (`-100...` groups are `supergroup`) would be quarantined. This is a deliberate restriction but must match the real channel types.

---

## 7. Admin approval readiness

| Requirement | Status | Evidence |
|---|---|---|
| Authentication | Cloudflare Access JWT, mapped to a provisioned `admin_access_identities` row | `admin-auth-handler.mjs`, `0002` |
| Session | `__Host-nexora-session` cookie, hashed token, TTL 300–28,800 s | `session-security.mjs` |
| CSRF | Double-submit + `Origin` check on all non-GET admin routes | `admin-authorization-middleware.mjs` |
| Login rate limit | 5 attempts / 15 min per hashed IP | `0003`, `admin-auth-handler.mjs` |
| Authorization | Exact-route registry: method + path → permission + allowed roles | `admin-authorization-middleware.mjs` |
| Review endpoint | `GET /admin/api/signals/outbox/candidate`, owner only | `publication-approval-admin-route.mjs` |
| Approval transition | `POST /admin/api/signals/outbox/authorize`, owner only, phrase + fingerprint + expiry | same file |
| Rejection transition | **MISSING** — no reject/revoke route, although `REVOKED` state and triggers exist | `0010` |
| Audit trail | `signal_publication_authorization_audit` + admin audit events | `0010`, `d1-security-repository.mjs` |
| Approval vs publication separation | **YES** — approval writes a ledger row; a separate owner-only call performs delivery | verified |
| Duplicate approvals | Blocked by `UNIQUE(delivery_id)` and the single-statement binding trigger | `0010` |
| Admin UI | **MISSING** — API only | no UI files |
| Telegram-based admin | **MISSING** — dispatch callback unimplemented | `create-worker.mjs:24-28` |

Missing components, explicit list:

1. Rejection / revocation endpoint and its audit path.
2. Candidate listing endpoint (only single-item preview by idempotency key exists).
3. Any admin UI or operator console.
4. Telegram bot command surface (if Telegram-based approval is wanted).
5. A provisioning path for `admin_access_identities`, roles and permissions (no script or migration seeds found).

**Permission-map inconsistency (P2).** The central map in `src/security/access-control.mjs` does not contain `signals:publication:preview`, `signals:publication:authorize`, `signals:delivery:execute`, or `reporting:runner_source:ingest`. Enforcement still works because the middleware uses the route registry's declared roles, but the canonical permission list and the route permissions have drifted apart. Any future code that calls `hasPermission()` for these routes will deny them.

---

## 8. Database and security findings

### Tables (30)

`admin_access_identities`, `admin_login_rate_limits`, `audit_events`, `gold_report_*` (3), `mt5_history_deal_conflicts`, `mt5_history_deal_evidence`, `notice_deliveries`, `principals`, `role_assignments`, `runner_ingest_batch_conflicts`, `runner_ingest_batch_receipts`, `runner_ingest_projection_batch_staging`, `runner_lifecycle_event_*` (2), `runner_source_record_*` (3), `scheduled_notices`, `sessions`, `signal_publication_*` (7), `subscriptions`, `support_cases`, `telegram_updates`.

### Findings

| ID | Severity | Finding |
|---|---|---|
| DB-1 | P1 | **Duplicate migration prefix `0009`.** `0009_gold_report_publication_atomicity.sql` and `0009_runner_source_record_quarantine_receipts.sql` both exist. Wrangler applies them in lexical order, so the order is deterministic today, but a prefix collision is fragile and hides intent. |
| DB-2 | P2 | **No candidate table.** Candidate state cannot be reviewed, counted, or audited after ingestion; the projection is recomputed from raw evidence each time. |
| DB-3 | P3 | **No observability tables.** Outbox `UNKNOWN` and `QUARANTINED` rows have no queue view, metric, or reconciliation cursor. |
| SEC-1 | P2 | **No fetch timeout** on the Telegram send. A stalled connection leaves a row in `SENDING` until `expireSendingLeasesToUnknown()` runs — which nothing runs. |
| SEC-2 | P2 | **Permission-map drift** (section 7). |
| SEC-3 | P3 | **`node --test tests/` runs only `*.test.mjs`.** The Python suites are not part of that command and are not run by any local script. |
| SEC-4 | OK | No secrets, tokens, chat IDs, or account data are committed. `git grep` finds no `bot` token literal; Wrangler configs use placeholder database ids. |
| SEC-5 | OK | Ingest route requires digest header, caps body at 2 MiB and records at 500, and requires UTF-8 JSON. |
| SEC-6 | OK | Approval evidence and all evidence ledgers are append-only by trigger. |

### Atomicity and idempotency

- Ingest: one D1 batch; receipt insert is gated by a staging trigger; duplicate batch ids and overlapping ranges are rejected with conflict rows (`0009_runner...`, `0012`).
- Outbox: reservation is `INSERT OR IGNORE` plus deterministic key; claim is a single conditional `UPDATE ... RETURNING`.
- Delivery: lease token + attempt id + invocation id bind each persisted outcome to one invocation.

---

## 9. Test evidence matrix

Executed in this audit, in the isolated worktree:

| Suite | Command | Result |
|---|---|---|
| Node | `node --test tests/` | **616 tests, 616 pass, 0 fail, 0 skipped** (Node v26.13.1, ~5.0 s) |
| Python | `python -m unittest discover -s tests/reporting -p "test_*.py"` | **69 tests, 65 pass, 4 error** (Python 3.13.17, Windows) |

Python errors: 4 uploader tests fail at `ssl._create_default_https_context()` with `ssl.SSLError: [SSL] unknown error`. The failure happens inside CPython's `urllib` setup, before any test assertion, on this Windows machine. It is an environment defect, not proven code failure. CI uses Python 3.11 on Linux; its result is **UNKNOWN**.

| Area | Test files | Style |
|---|---|---|
| `tests/security/` | 14 | Node unit + `node:sqlite` schema tests |
| `tests/signals/` | 21 | Node unit + `node:sqlite` outbox/ledger |
| `tests/reporting/` | 34 `.test.mjs` + 6 `test_*.py` + 1 e2e script | Node unit + `node:sqlite` + Python synthetic |
| `tests/diagnostics/` | 1 | read-only diagnostic harness |
| `tests/fixtures/` | 34 files | SQL reject fixtures, JSON fixtures, Worker harnesses |

| Boundary | Coverage |
|---|---|
| Auth middleware, session, CSRF | covered (injected JWT verifier) |
| Atomic ingest repository | covered on `node:sqlite` |
| Projection integrity and fail-closed | covered on `node:sqlite` |
| Outbox claim/mark/quarantine races | covered on `node:sqlite` |
| Approval route | covered on `node:sqlite` |
| Telegram adapter | synthetic `fetchImpl` only |
| Real Telegram API | **no test** |
| Wrangler + local D1 (Workers runtime) | **exists, NOT RUN here** — `tests/reporting/v31_runner_worker_atomic_e2e.py`, `wrangler.d1-atomic-runner-worker-e2e-ci.toml` |
| Remote D1 / production Worker | **no test, by policy** |

### CI evidence

| Fact | Status |
|---|---|
| Actual workflow run results for PR #36 | **UNKNOWN** — no GitHub token; run ids cannot be read |
| Workflow triggers include the baseline branch | **NO.** `.github/workflows/security-tests.yml` lists `research/v31-atomic-ingest-receipts-20261212` and `research/v31-relay-ack-recovery-*`, but not `research/v31-persisted-signal-projection-20261212` and not `research/v31-runner-relay-jsonl-core-*` / `research/v31-runner-live-relay-contract-*` |
| `runner-atomic-ingest.yml` covers the baseline | **NO** — it triggers only for pushes to `research/v31-atomic-ingest-receipts-20261212` or PRs whose base is `develop` |
| Documentation CI claims (e.g. 540 passed, run `48278673539`) | refer to **earlier** heads (PR #27), not the baseline. Not re-verified. |

Consequence: the current 616-pass result is a **local** result. It is not CI evidence for PR #36.

---

## 10. Prioritized development roadmap

Every task lists: problem, evidence, files, dependencies, acceptance criteria, required tests, canonical-contract impact, and approval need.

### P0 — Correctness and safety blockers

**P0-1 Add the baseline branch to CI triggers**
- Problem: no workflow runs for the current research chain, so no test evidence exists.
- Evidence: `.github/workflows/security-tests.yml` branch/push lists; `runner-atomic-ingest.yml:3-31`.
- Files: `.github/workflows/security-tests.yml`, `.github/workflows/runner-atomic-ingest.yml`.
- Dependencies: none.
- Acceptance: a push to the branch runs the full Node suite, the Python suite and both local-D1 stages; a green run id is recorded.
- Tests: existing suites only. No contract change. No approval beyond CI config review.

**P0-2 Add a hard timeout to the Telegram send**
- Problem: a hung `fetch` leaves a delivery in `SENDING` indefinitely; nothing expires leases.
- Evidence: `telegram-outbox-delivery-adapter.mjs:126-140`; no `crons` in any config.
- Files: adapter, `d1-signal-outbox-repository.mjs`.
- Acceptance: `AbortSignal.timeout` (configurable, default ≤ 10 s) is used; abort maps to `UNKNOWN`; a test covers it.
- Tests: adapter unit test with a never-resolving fetch. No canonical contract change. Requires approval (touches delivery semantics config).

**P0-3 Resolve duplicate migration prefix `0009`**
- Problem: two files share prefix `0009`; order is lexical only.
- Evidence: `db/migrations/0009_*`.
- Acceptance: a documented decision — either rename the Runner file to `0013_*` with a new migration in isolated test D1, or record the imposed order in a migration README. Renaming a migration that may already be applied in any environment is a canonical change: **explicit approval required.**

### P1 — Missing core integration functionality

**P1-1 Persist projected candidates (new table + repository)**
- Problem: projection output is discarded, so no downstream stage can reference it.
- Evidence: `d1-v31-persisted-signal-projection.mjs:65`; no candidate table in `db/migrations`.
- Files: new migration, new repository, projection module.
- Dependencies: P0-3 decision.
- Acceptance: candidates are stored with batch id, source identity, signal id, status, payload digest; re-projection is idempotent (`UNIQUE(batch_id, signal_id)`); raw evidence stays untouched.
- Tests: `node:sqlite` idempotency test, duplicate and conflict cases. **New canonical table — approval required.**

**P1-2 Candidate → outbox reservation boundary**
- Problem: `reserveSignal()` has no production caller.
- Evidence: only `src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs:64,132,166`.
- Acceptance: one owner-only function reserves `ORDER_ACCEPTED_SIGNAL_CANDIDATE` rows for the approved destinations, with a deterministic payload, and refuses non-eligible candidates. No send in the same call.
- Tests: reservation idempotency, ineligible status, payload digest. Contract: reuses `0004` tables; **approval required**.

**P1-3 Delivery timeout/lease expiry owner**
- Problem: nothing calls `expireSendingLeasesToUnknown()`.
- Acceptance: called at the start of every delivery attempt, or by a scheduled job. Tests: expired lease → `UNKNOWN`.

### P2 — Admin approval and publication workflow

- **P2-1 Rejection/revocation route** (`POST /admin/api/signals/outbox/revoke`, owner only) with audit event. Contract exists (`0010`, `REVOKED`); route and tests missing.
- **P2-2 Candidate listing/pagination** for review (`GET .../outbox/candidates?status=RESERVED`), owner only.
- **P2-3 Admin UI** or a documented operator runbook replacing it. No UI exists; decide which one is in scope before building.
- **P2-4 Permission-map alignment** — add the four `signals:*` / `reporting:*` permissions to `access-control.mjs`, or delete the unused map usage and document the route registry as the single source.
- **P2-5 Admin provisioning path** for principals, roles, and `admin_access_identities`.

### P3 — Telegram delivery reliability and reconciliation

- **P3-1 Reconciliation job** — a scheduled Worker entry point that calls `expireSendingLeasesToUnknown()` and attempts late-success reconciliation from durable evidence. Requires a cron trigger and a new binding decision.
- **P3-2 Attempt ledger reconciliation report** — read-only listing of `UNKNOWN`, `QUARANTINED`, and `FAILED_TERMINAL` rows.
- **P3-3 Channel-type verification** — confirm each real destination is `channel` and its id is negative; document it without committing IDs.
- **P3-4 Delivery telemetry** — counters for attempts, outcomes, and unknown rate (P4 dependency).

### P4 — Monitoring, analytics, operational readiness

- **P4-1 Outbox/ingest health endpoint** (owner-only, read-only counts).
- **P4-2 Daily report pipeline link** — the gold reporting stack is separate from the signal pipeline; define whether they share the outbox.
- **P4-3 Runbook for `UNKNOWN` handling** — explicit, operator-facing.
- **P4-4 Backup/restore and retention policy** for immutable evidence tables.

---

## 11. Explicit production blockers

1. **No approved production configuration.** No real chat IDs, bot token, Access audience, or trusted origin in the repo. Correct, but it means nothing is deployable.
2. **No end-to-end path from a Runner batch to an approved, delivered message.** The chain breaks at stage 8.
3. **No scheduled execution.** Even a fully approved delivery waits for a human HTTP call.
4. **No reconciliation loop.** `UNKNOWN` is a terminal state in practice.
5. **No CI evidence for the baseline.** All green numbers in this audit are local.
6. **No admin UI and no Telegram admin surface.** Operators have raw JSON endpoints only.
7. **`develop` does not contain this work.** Anyone branching from `develop` starts from five files.
8. **Duplicate migration prefix** is an unresolved schema-hygiene risk.
9. **No real-Telegram test record.** Delivery correctness against the API is unproven.
10. **Nothing here is merged or approved.** Do not treat PR inclusion in history as approval.

---

## 12. Recommended next implementation task

**Smallest safe step: P0-1 — add the current research chain to CI triggers, then capture a real run id.**

Why this one:

- It changes only workflow configuration; no source, schema, or contract change.
- It converts the 616-pass local result into reviewable evidence for the exact baseline SHA.
- It is the prerequisite for every later task, because none of them can be merged without a green run on its own branch.
- It touches no production system.

Scope for the follow-up change (not performed in this audit):

1. Add `research/v31-runner-relay-jsonl-core-20261209`, `research/v31-runner-live-relay-contract-20261209`, `research/v31-persisted-signal-projection-20261212`, and `research/post-pr36-integration-audit-*` to the `push` and `pull_request` branch lists in `security-tests.yml`.
2. Add `research/v31-persisted-signal-projection-20261212` to the allowed push branches in `runner-atomic-ingest.yml`, or change that workflow's PR filter to cover research bases.
3. Run the workflow and record the run id in the operations snapshot.

After that: **P1-1 (persist projected candidates)** is the first functional step, and it needs explicit approval because it adds a canonical table.

---

## Appendix A — Audit method and limits

- All claims come from reading files at `5ad8675` or from commands run in the isolated worktree. Nothing was inferred from document titles.
- PR state, reviews, bases, and workflow run results are **UNKNOWN**: the repo is private and no GitHub token was available.
- Wrangler/local-D1 E2E stages were **not run**. Network access to Cloudflare was not used.
- No Telegram API call was made. No MT5 or SP2L connection was made.
- No migration was applied to any database. No deployment was performed.
- 15 pre-existing worktrees were left untouched, including the ones with uncommitted changes.
