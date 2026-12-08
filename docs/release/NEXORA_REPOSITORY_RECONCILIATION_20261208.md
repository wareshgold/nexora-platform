# NEXORA Repository Reconciliation and First-Signal Blockers

Date: 2026-12-08
Related: `NEXORA_FIRST_SIGNAL_RELEASE_READINESS_20261208.md`
Status: READ-ONLY REPOSITORY AUDIT; no branch merges, migrations, deployment, Worker calls, or Telegram sends.

## 1. Branch ancestry measured against `develop`

The following comparisons were performed on 2026-12-08. Every listed branch was ahead of `develop` and reported zero commits behind. These are ancestry counts, not readiness scores.

| Branch | Ahead | Behind | Observed scope |
|---|---:|---:|---|
| `docs/roadmap-current-state-20261206` | 10 | 0 | `docs/PROJECT_ROADMAP_2026-12-06.md` |
| `docs/signal-outcome-policy-snapshot-20261207` | 1 | 0 | `docs/signals/NEXORA_SIGNAL_PUBLICATION_AND_OUTCOME_POLICY_SNAPSHOT_2026-12-07.md` |
| `feature/cloudflare-delivery-audit-20261207` | 181 | 0 | Security, outbox, attempt ledger, diagnostics, Telegram response classifier, delivery audit |
| `feature/daily-weekly-gold-performance-20261207` | 428 | 0 | Above foundations plus read-only MT5 history ingestion, runner event evidence, reporting projections and tests |
| `feat/telegram-vip-channel-foundation-20261205` | 167 | 0 | VIP, security, outbox and signal source/delivery contracts |
| `feature/security-p0-20261203` | 98 | 0 | P0 security and initial signal delivery foundations |
| `snapshot/nexora-status-2026-12-07` | 177 | 0 | Frozen operational snapshot and diagnostics |

The new release-readiness branch is one documentation commit ahead of `develop`, zero behind. Do not merge the large feature branches solely because they are ahead. Their base/commit histories, migrations, tests, and dependency order require a separate integration review.

## 2. Source documents reconciled

### Roadmap snapshot (2026-12-06)

File: `docs/PROJECT_ROADMAP_2026-12-06.md` on `docs/roadmap-current-state-20261206`.

Key decisions/blockers:
- Product and channel foundations exist, but the project is not production-release ready.
- All four Telegram destination IDs/types, bot membership, admin roles, and posting permissions still require exact read-only verification.
- Attempt Ledger PRs and several documentation/security PRs were still Draft at snapshot time.
- The owner must select whether the first publication scope is clearly labelled Demo/research notices only or whether trading-event publication waits for a separately approved live source.
- The inspected V3.1 runner is Demo/research, not an approved live customer source.
- No production Worker deployment, production D1 migration, Telegram signal publication, customer invitation, or Runner integration is authorized by the roadmap.

### Signal publication/outcome policy snapshot (2026-12-07)

File: `docs/signals/NEXORA_SIGNAL_PUBLICATION_AND_OUTCOME_POLICY_SNAPSHOT_2026-12-07.md` on `docs/signal-outcome-policy-snapshot-20261207`.

Provisional owner policy:
- VIP Persian and English are intended to receive the complete authorized live-signal stream and eligible lifecycle/outcome updates.
- Public channels may receive a selected subset of live signals and transparent performance reporting.
- Persian/English must preserve identical source trading values and signal identity.
- Signal-level market outcome and connected-account execution outcome are separate records.
- RR anchors, price source/side, tick-vs-OHLC touch, intrabar ordering, spread/gap/session behavior, expiry/invalidation, and publication cadence remain unresolved.
- The snapshot does not approve an RR outcome engine, trading logic, or Telegram publication.

### Operational status snapshot (2026-12-07)

File: `docs/operations/NEXORA_STATUS_SNAPSHOT_2026-12-07.md` on `snapshot/nexora-status-2026-12-07`.

Critical finding: the full production-intended path is not implemented:

`Runner → authenticated Worker signal ingress → D1 outbox/attempt ledger → Telegram sendMessage → persisted response evidence`

Specifically:
1. No authenticated Runner signal-ingress endpoint is wired into the Worker factory.
2. No Worker orchestration connects the D1 outbox/attempt ledger to an actual Telegram `sendMessage` adapter.
3. No integrated path persists normalized Telegram response evidence against the exact attempt.
4. No end-to-end Worker test proves the complete path against isolated staging D1 and a controlled Telegram destination.

The pure response classifier, outbox repository, attempt ledger, and scheduled-delivery abstraction are not an integrated signal publisher. A direct D1 CLI query or read-only health probe is not proof of Worker repository-method behavior or Telegram delivery.

### Source event audit (2026-12-05)

File: `docs/signals/SP2L_V31_SOURCE_EVENT_AUDIT.md` on `feature/cloudflare-delivery-audit-20261207`.

Observed source sequence:
`CANDIDATE → ORDER_ATTEMPT → ORDER_RESULT → TELEGRAM_SIGNAL`

- The runner creates a signal key in the form `symbol:trigger_time:direction`.
- Its own Telegram notification is called only after `ORDER_RESULT.success` is true.
- `TELEGRAM_SIGNAL.success` describes Telegram delivery, not a broker fill.
- `TELEGRAM_DEAL_LIFECYCLE` is a deal-notification event, not a new signal producer.
- Candidate/order/deal/position event classes must remain distinct.

Inspected V3.1 research configuration:
- `SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101`
- `TP_R=4.0`
- `ORDER_MODE=PENDING_LIMIT_RESEARCH`
- `SL_ANCHOR=SPIKE_CANDLE_EXTREME_RESEARCH`
- `PENDING_TTL_MINUTES=30`
- `VOLUME=0.01`
- Demo-only / non-canonical provenance.

The existing generic signal formatter labels TP as `TP (1R)` despite the inspected config declaring `TP_R=4.0`. It must not be forwarded or reused as a customer template.

### Gateway result gate (2026-12-05)

File: `docs/signals/V31_GATEWAY_RESULT_PUBLICATION_GATE.md`.

For the inspected pending-limit research path, `ok=true` alone is insufficient. The proposed gate additionally requires:
- `dry_run === false`;
- `order_mode === "PENDING_LIMIT_RESEARCH"`;
- non-zero broker order ticket;
- `verification.verified === true`;
- broker-stored Entry/SL/TP matching the submitted structured candidate;
- an explicitly permitted environment/source policy.

Only if pending state is actually established may the customer-facing initial state be ENTRY PENDING. It is not a fill.

### Signal publication contract and timing decision

Files:
- `docs/signals/SIGNAL_PUBLICATION_CONTRACT.md`
- `docs/signals/SIGNAL_PUBLICATION_TIMING_DECISION.md`

The publisher is a delivery adapter, never a strategy engine. It must not scan prices, reconstruct patterns, derive Entry/SL/TP, decide BUY/SELL, infer fills, or alter values during localization.

The provisional timing decision selects the first successful source execution result, with initial state ENTRY PENDING only when source evidence confirms pending order state. This is still blocked by source-semantic verification and owner source-scope approval.

### Gold reporting development snapshot (2026-12-07)

File: `docs/reporting/NEXORA_GOLD_REPORTING_DEVELOPMENT_SNAPSHOT_2026-12-07.md` on `feature/daily-weekly-gold-performance-20261207`.

This branch has significant read-only reporting/evidence work and CI evidence, but it does not make a first signal publisher ready:
- Runner lifecycle adapter and immutable event-evidence storage exist as isolated/research components.
- Signal evidence snapshot preserves raw Runner values and explicit identifiers; lifecycle/outcome remains unclassified.
- RR1–RR3 are display-only projections under an owner convention; RR4 preserves the source TP after consistency checks. These projections do not prove touch/fill/partial-close semantics.
- Active local Runner source attestation is still pending in the snapshot.
- Worker route integration, D1 remote publication integration, Telegram send, and customer publication remain disabled.
- Several outcome and reporting semantics remain unresolved.

## 3. Correct first-signal interpretation

Given the current source evidence, the only potentially feasible first publication scope by 2026-12-11 is a clearly labelled **Demo/research notice**, and only if the owner explicitly approves that scope and all source/delivery gates pass.

A live customer signal is not currently authorized or supported by the inspected source. The V3.1 Runner is Demo/research and its Strategy A geometry/semantics are not promoted to canonical production rules by this audit.

The deadline must not be met by:
- converting a candidate into a signal;
- treating `ORDER_RESULT` as a fill;
- treating the Runner's own `TELEGRAM_SIGNAL` as independent proof of a trade;
- using the deal lifecycle outbox as a new-signal trigger;
- copying the inconsistent `TP (1R)` formatter;
- deriving missing fields or outcome levels;
- publishing a Demo event as Real/live.

## 4. Recommended execution order

1. Obtain owner choice: Demo/research-only first notice, or wait for approved live source.
2. Confirm current local Runner source identity read-only against the audited Git blobs; do not assume installed bytes match.
3. Run existing isolated source-attestation script/tests and record the exact commit/config/source hashes.
4. Verify exact gateway result fields and pending-order readback using synthetic tests and authorized local evidence; no live trade or runner changes.
5. Freeze a minimal source event allowlist and schema; exclude candidate-only, failed, dry-run, ambiguous, and deal-lifecycle events.
6. Verify all four Telegram destinations read-only and preserve the private evidence outside Git.
7. Complete the Worker ingress → outbox/attempt → Telegram adapter integration on an isolated branch and isolated D1/test destination; do not touch the production Worker or production D1.
8. Prove bilingual payload parity, idempotency, ambiguous-send handling, and exact Telegram message evidence in an isolated test destination.
9. Request explicit human approval for the exact signal, environment label, language payloads, destinations, and send.
10. Publish only if the approved source emits a qualifying event before expiry. Otherwise record no qualifying signal.

## 5. Pull discipline

The user should not pull `feature/cloudflare-delivery-audit-20261207` or `feature/daily-weekly-gold-performance-20261207` wholesale yet. The local worktree's status must be inspected before any branch operation, and the intended integration base must be selected after reviewing the PR/migration dependency graph.

Documentation-only changes do not require local pull. When a local source attestation or isolated test becomes necessary, request one exact branch and provide one pasteable PowerShell command with a short expected output.
