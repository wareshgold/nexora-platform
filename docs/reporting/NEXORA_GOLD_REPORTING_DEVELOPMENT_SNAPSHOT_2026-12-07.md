# NEXORA development snapshot — 2026-12-07

## Snapshot identity

- Repository: `wareshgold/nexora-platform`
- Branch: `feature/daily-weekly-gold-performance-20261207`
- Snapshot baseline commit: `bbf5eb91bddd9fba84b1ce38eca9eb55b170b8316a397ccd4eb5aa71b58ddb58`
- Current development commit at this snapshot update: `80c85b55ec4ffdc2d68da7e92706a64f401f5eb4bae680183df16e104b213d3f`
- Scope: research/development-only gold performance reporting ingestion.
- This snapshot records implementation state; it does not authorize deployment, remote migration, MT5 collection, Telegram delivery, signal publication, or production activation.

## Implemented

1. Reporting contracts and source audits:
   - `docs/reporting/NEXORA_GOLD_DAILY_WEEKLY_PERFORMANCE_REPORT_CONTRACT.md`
   - `docs/reporting/NEXORA_GOLD_LIFECYCLE_EVENT_SOURCE_AUDIT.md`
   - `docs/reporting/NEXORA_GOLD_READ_ONLY_MT5_HISTORY_ADAPTER_SPEC.md`
2. Read-only local MT5 history collector:
   - `scripts/reporting/collect_mt5_history_readonly.py`
   - Preserves raw deal fields and timestamp values; distinguishes valid empty history from source error.
   - Restricts symbol scope to XAUUSD family and uses privacy-safe account fingerprinting.
   - Query completeness and timestamp basis remain explicitly unverified.
3. Raw evidence ingestion:
   - `src/reporting/mt5-history-adapter.mjs`
   - `src/reporting/d1-mt5-history-evidence-repository.mjs`
   - `src/reporting/mt5-history-ingestion-service.mjs`
   - `src/reporting/mt5-history-admin-route.mjs`
   - `db/migrations/0007_mt5_history_deal_evidence.sql`
   - Immutable deal evidence and append-only conflicting-payload records; replay-safe deal identity per server/account namespace.
   - Admin route helper is opt-in and disabled unless explicitly registered/enabled by the Worker factory.
4. Existing-export uploader:
   - `scripts/reporting/upload_mt5_history_export.py`
   - HTTPS-only, bounded requests, no redirects and no automatic retry; requires Cloudflare Access service token plus NEXORA Admin session/CSRF environment values.
   - No MT5 connection and no Telegram publishing.
5. End-to-end ingestion integration tests:
   - `tests/reporting/mt5-history-ingestion.integration.test.mjs`
   - Exercises collector-envelope JSON through the protected route, ingestion service and isolated SQLite-backed D1 adapter.
   - Covers initial insert, overlapping replay, conflicting duplicate preservation, valid-empty vs source-error, account namespace isolation, quarantined/incomplete rows, and audit persistence failure.
6. RR1–RR4 source mapping and initial-signal view model:
   - `src/reporting/gold-rr-price-projection.mjs`
   - `src/reporting/gold-signal-view-model.mjs`
   - Audited upstream V3.1 config stores one TP at 4R plus Entry/SL/Risk; no independent RR1–RR3 broker TP fields.
   - RR1–RR3 are display-only projections under the owner's explicit R-level convention; RR4 preserves source TP after consistency checks.
   - Stale generic source label `TP (1R)` conflicts with the V3.1 config's numeric 4R TP; numeric candidate calculation takes precedence over that stale label.
   - This does not establish RR1 price-touch/fill or partial-close lifecycle semantics.
7. Persian presentation renderer:
   - `src/reporting/persian-gold-message-renderer.mjs`
   - Persian initial signal, TP1 update, Risk Free + final exit, SL update, public/VIP daily, and public/VIP weekly templates.
   - Premium-trader style; 🪙 XAUUSD; 🔻 SELL; RR1–RR4 price levels from the source-aligned view-model projection; no account type; mandatory capital-management warning.
   - Telegram HTML escaping and 4096-character bound.
   - Renderer only: no RR/pip/P&L/win-rate calculations, lifecycle inference, Outbox, or Telegram send.
8. Local source attestation:
   - `scripts/reporting/attest_gold_rr_source_snapshot.py`
   - Reads only the three audited source files; computes Git blob SHA-1 and SHA-256; verifies `TP_R=4.0` and `XAU_PIP_SIZE_PRICE=0.1`.
   - Does not import or execute runner code, connect to MT5, inspect state files, or modify files.
   - `tests/reporting/test_attest_gold_rr_source_snapshot.py` covers exact match, changed/missing files, and config mismatch.
   - Active local runner bytes have not yet been attested; historical GitHub source evidence must not be assumed to match the installed runner.
9. Tests and CI:
   - Existing adapter, repository, admin-route, collector, uploader, and ingestion integration tests remain.
   - New renderer, RR projection, signal view-model and local source-attestation tests.
   - Workflow run #210, ID `47821298112`, success for Persian renderer.
   - Workflow run #224, ID `47822448897`, success for RR projection and source-aligned signal view-model.
   - Workflow run #227, ID `47822756320`, success including read-only source-attestation tests and isolated local D1 checks.
   - Workflow run #226, ID `47822750062`, success for the attestation implementation commit before its test commit.
   - No remote D1 or production deployment.

## Current RR/source-attestation milestone

Owner-reviewed RR price-level semantics are implemented as a display-only projection. The upstream source snapshot contains one broker TP at 4R, not four separate TP orders. RR1–RR3 are derived display levels; they do not prove a touch, fill, or partial close. The active local runner source still requires read-only byte attestation.

## Current Persian presentation milestone

Owner-reviewed design decisions and first implementation are recorded in:
- `docs/reporting/NEXORA_PERSIAN_GOLD_MESSAGE_PRESENTATION_CONTRACT.md`
- `docs/reporting/NEXORA_GOLD_DAILY_WEEKLY_PERFORMANCE_REPORT_CONTRACT.md`

The current renderer is presentation-only. It must not be connected to the customer publication Outbox until the unresolved source and calculation gates below are completed. English parity is not yet implemented.


## Runner lifecycle event ingestion milestone

- Added `src/reporting/runner-lifecycle-event-adapter.mjs` to consume the Runner's structured JSON event stream or JSONL records.
- Preserves the complete raw event and explicit `signal_id`, order, position, and deal identifiers; malformed, unsupported, and non-XAUUSD records are quarantined.
- For `TELEGRAM_DEAL_LIFECYCLE`, projects display RR1–RR4 only when explicit BUY/SELL direction and theoretical Entry/SL/TP are present and the existing RR4 consistency check passes.
- Preserves event types and numeric MT5 enums without assigning business meanings to `entry`, `reason`, `type`, `state_code`, or trail retcodes.
- Added synthetic tests based on the supplied Runner event shapes, including BUY/SELL target projection, same-signal deal linking, trailing evidence preservation, malformed JSONL, and XAUUSD scope enforcement.
- Added explicit identifier correlation: order, position, deal, and signal namespaces link only through source-provided IDs; numeric order/position equality alone does not join records, and multi-signal collisions remain ambiguous.
- This adapter is pure and read-only; it is not connected to Worker routing, D1, MT5, Telegram, or publication.

## Explicitly unresolved — do not infer

- Broker history timestamp basis and completeness.
- Approved Tehran-day boundary mapping from raw MT5 timestamps.
- Gold pip unit and aggregation convention.
- Partial close, reversal, close-by and multi-deal position reconciliation.
- Account-currency requirements and any USD display eligibility.
- Hypothetical 0.01-lot calculation methodology.
- Local runtime attestation of audited source/config blobs (diagnostic implemented; local result pending).
- RR1 touch-vs-fill and partial-close semantics; risk-free evidence, final trailing-exit evidence and SL outcome classification.
- Weekly publication time and late-data correction policy.
- VIP private-channel permissions and Telegram send success evidence.

## Safety and operational boundaries

- No daily/weekly P&L or pip aggregation is implemented as canonical output.
- No customer-facing report or signal is generated or published.
- No live Worker deployment, remote D1 migration/write, Telegram send, or real MT5 action is authorized.
- No changes to the separate trading runner.
- Do not merge this branch to `develop`/main without explicit approval.
- Preserve local untracked draft `docs/reporting/NEXORA_DAILY_WEEKLY_PERFORMANCE_REPORT_CONTRACT.md` in the user's local worktree; it has not been overwritten or removed.

## Next engineering stage

Next: validate the Runner event adapter in CI, then design a durable append-only event-evidence store that can ingest these event envelopes without interpreting lifecycle enums. In parallel, complete read-only local source attestation. Only after source identity and event semantics are verified should the position lifecycle/reconciliation and target-touch rules be frozen. Do not publish or classify customer outcomes yet.

10. Runner lifecycle event evidence store:
   - `db/migrations/0008_runner_lifecycle_event_evidence.sql`
   - `src/reporting/d1-runner-lifecycle-event-evidence-repository.mjs`
   - `src/reporting/runner-lifecycle-event-ingestion-service.mjs`
   - `tests/reporting/d1-runner-lifecycle-event-evidence-repository.test.mjs`
   - Deterministic raw JSON + SHA-256 identity; exact replays deduplicate per server/account namespace, while changed snapshots remain separate evidence.
   - Indexed explicit signal/order/position/deal IDs; signal lookup resolves connected event groups through the adapter's explicit identifier graph and returns AMBIGUOUS rather than selecting conflicting signal IDs.
   - Append-only evidence and conflict tables; isolated local D1 CI checks only. No Worker route, uploader, remote migration, or publication integration.

- Added an opt-in Admin ingestion route at `POST /admin/api/reporting/runner-events/ingest`, registered only when `enableGoldReportingIngest: true` is explicitly set. It requires the existing Admin session/CSRF authorization, bounded payloads, D1 event evidence persistence, and a security audit write. Default Worker routing remains 404; no deployment or remote D1 changes.

11. Local Runner log extraction and explicit export uploader:
   - `scripts/reporting/extract_runner_lifecycle_events.py` parses complete event objects from mixed/pretty JSON logs and compact JSONL without connecting to MT5 or changing the input. It records source SHA-256, account namespace, and bounded malformed-record quarantine evidence.
   - `scripts/reporting/upload_runner_lifecycle_event_export.py` sends a pre-existing export to the opt-in Admin route in bounded batches, with Access + Admin session + CSRF, no redirects and no automatic retries.
   - Source quarantine and adapter quarantine both force PARTIAL status. Unsupported events/non-gold events are not silently accepted as complete.
   - Added source-quarantine propagation tests and explicit audit-action authorization for `reporting.runner_lifecycle_event_ingest`.
   - No local log was accessed, no upload was sent, no Worker deployed, no remote D1 migration/write, and no Telegram publication.

- Extraction now preserves unsupported event objects and non-XAUUSD event objects in local quarantine; the uploader blocks any locally quarantined/unsupported/non-gold export before network I/O. Only clean, adapter-supported XAUUSD event exports are eligible for upload.
- Added explicit authorization for the Runner-ingestion audit action in the security repository; the first CI run exposed a missing allowlist entry and a test-only bind-index mismatch, both corrected. All-rejected batches remain QUARANTINED rather than appearing accepted.

12. Read-only signal event query: `POST /admin/api/reporting/runner-events/signal-query` is registered alongside ingestion only under the explicit gold-reporting Worker option. It returns raw linked event evidence or an explicit ambiguous/no-link/query-limit status, with Admin session/CSRF and read-audit. Account-wide correlation is bounded at 5,000 stored events; request and response sizes are bounded. No outcome or report metrics are inferred.


## Signal evidence snapshot and Tehran period-window milestone

13. Immutable per-signal evidence snapshot:
   - `src/reporting/gold-signal-evidence-snapshot.mjs`
   - `src/reporting/gold-signal-evidence-snapshot-service.mjs`
   - `tests/reporting/gold-signal-evidence-snapshot.test.mjs`
   - `tests/reporting/gold-signal-evidence-snapshot-service.test.mjs`
   - `docs/reporting/NEXORA_GOLD_SIGNAL_EVIDENCE_SNAPSHOT_CONTRACT.md`
   - `docs/reporting/NEXORA_GOLD_SIGNAL_EVIDENCE_SNAPSHOT_SERVICE.md`
   - Uses the existing scoped `listBySignal` repository lookup; does not introduce a second correlation algorithm.
   - Preserves exact raw Runner values and separates theoretical Entry/SL/TP from broker `price_open`/`sl`/`tp` and trailing SL observations.
   - Preserves order, position, and deal identifiers independently, plus raw source event payloads and canonical flags.
   - Linked events connected by an explicit broker identifier may omit a repeated `signal_id`; a conflicting non-null signal ID is rejected.
   - Ambiguous, no-link, and query-limit results never expose attributed events.
   - Lifecycle, outcome, and report eligibility remain `UNCLASSIFIED` / `NOT_ESTABLISHED`. No TP touch/fill, Risk Free, trailing exit, SL result, position closure, pips, P/L, or totals are inferred.
   - Snapshot construction clones source JSON and returns deeply frozen output without freezing/mutating caller-owned input.

14. Deterministic Tehran reporting calendar:
   - `src/reporting/tehran-gold-reporting-windows.mjs`
   - `tests/reporting/tehran-gold-reporting-windows.test.mjs`
   - `docs/reporting/NEXORA_TEHRAN_GOLD_REPORTING_WINDOWS.md`
   - Daily helper returns the most recently completed Tehran calendar day, with the exclusive boundary at 00:00 `Asia/Tehran`.
   - Weekly helper returns the most recently completed Monday-Friday interval, ending at Saturday 00:00 Tehran.
   - Converts local-midnight boundaries with IANA timezone rules and returns explicit UTC boundaries.
   - This is calendar-only. It does not interpret MT5 history timestamps, claim collection completeness, reconcile positions, calculate metrics, schedule jobs, or publish reports.

15. Latest full CI validation:
   - Workflow run #286, ID `47996638644`, success: https://github.com/wareshgold/nexora-platform/actions/runs/47996638644
   - Node security/signal/reporting tests passed, including the new snapshot and Tehran window tests.
   - Python read-only MT5 collector tests passed.
   - Local isolated D1 migration, MT5 history evidence immutability, and Runner lifecycle event evidence immutability checks passed.
   - All D1 checks were local CI only; no remote D1 operation occurred.

## Current development boundary after this milestone

The code now has a report-ready per-signal evidence projection and deterministic Tehran calendar windows. It still intentionally does not generate daily/weekly numerical results. The next valid engineering gate is source/semantics attestation and position-level reconciliation; raw MT5 deal timestamps, close/partial-close/reversal semantics, pip aggregation, account currency, and hypothetical 0.01-lot calculation remain unresolved. No local runner log has been extracted or uploaded, no active local Runner bytes have been attested, no remote Worker/D1 integration was enabled, and no Telegram message was sent.


16. Fail-closed report readiness gate:
   - `src/reporting/gold-report-readiness-gate.mjs`
   - `tests/reporting/gold-report-readiness-gate.test.mjs`
   - `docs/reporting/NEXORA_GOLD_REPORT_READINESS_GATE.md`
   - Requires explicit attestations for complete MT5 history, verified timestamp basis, completed position reconciliation, account currency, pip unit/aggregation, source attestation, and approved lifecycle semantics.
   - Separates account-performance, pip-metric, hypothetical USD, VIP lifecycle, numerical report, daily/weekly Telegram publication, and VIP lifecycle publication readiness.
   - Missing attestations fail closed. Non-USD accounts cannot produce a hypothetical USD label through FX conversion.
   - This is a pure evaluator only; it is not connected to a Worker route, D1, Telegram, or any production enablement.


- Readiness-gate validation: workflow run #295, ID `47997033655`, success: https://github.com/wareshgold/nexora-platform/actions/runs/47997033655
  - Includes the new fail-closed readiness evaluator and independent VIP lifecycle publication gate.
  - Node security/signal/reporting tests, Python collector tests, and all isolated local D1 validation steps passed.


## MT5 deal semantics and first-pass position reconciliation milestone

17. Runtime enum capture and source mapping:
   - `scripts/reporting/collect_mt5_history_readonly.py` now captures the installed MetaTrader5 Python package version and runtime constants for the documented deal-type, deal-entry, and deal-reason families.
   - Missing or non-integer constants make enum metadata `PARTIAL`; the semantic mapper refuses incomplete, colliding, or unmapped enum values.
   - `src/reporting/mt5-deal-semantics.mjs` maps numeric deal values only through those captured constants; it does not hardcode enum integers.
   - `tests/reporting/mt5-deal-semantics.test.mjs` covers entry-in, exit, reversal, close-by, SL/TP/Stop Out reason evidence, non-position financial deal types, incomplete metadata, and collisions.
   - `docs/reporting/NEXORA_MT5_DEAL_ENUM_SEMANTICS_SOURCE_MAP.md` records official MQL5 references and the semantic boundary.

18. Full position-scoped history collection:
   - The read-only collector accepts `--position-id` as a separate mode, mutually exclusive with time bounds.
   - It uses the official `history_deals_get(position=...)` API filter to request all deals carrying that `DEAL_POSITION_ID`, so an entry outside the original daily/weekly time slice is not silently omitted.
   - It verifies the returned position ID and exact XAUUSD-family symbol; mismatches are preserved in quarantine and block completeness.
   - Position-query source scope and completeness are explicit in the envelope. The existing adapter now preserves upstream quarantine and original source-row count.
   - No MT5 action other than read-only history/metadata calls is added.

19. Constrained first-pass position reconciliation:
   - `src/reporting/mt5-position-reconciliation.mjs`
   - `tests/reporting/mt5-position-reconciliation.test.mjs`
   - `docs/reporting/NEXORA_MT5_POSITION_RECONCILIATION_CONTRACT.md`
   - Accepts only a complete position-filtered export with exact account/symbol/position identity, complete runtime enum metadata, broker volume step, and no quarantine.
   - Supports ordinary `DEAL_ENTRY_IN` additions plus opposite-direction `DEAL_ENTRY_OUT` partial exits; reconciles volume in broker volume-step units.
   - Only when remaining volume reaches zero does it expose `CLOSED_RECONCILED` and gross `profit` sum. Commission, swap and fee remain separate; commission is not subtracted from gross.
   - Open residual volume is not counted as a completed position.
   - Reversal, close-by, cancelled deals, same-millisecond ordering ambiguity, missing metadata, identity conflict, and volume mismatch remain blocked/review-required.
   - `outcomeClassification` stays `UNCLASSIFIED`; no TP1/TP4, Risk Free, trailing exit, or customer-facing SL/TP outcome is inferred.
   - This is a research-only reconciliation candidate, not an owner-approved partial-close/position aggregation policy or a daily/weekly report generator.

20. Latest full CI:
   - Workflow run #314, ID `47998264281`, success: https://github.com/wareshgold/nexora-platform/actions/runs/47998264281
   - Node security/signal/reporting tests passed, including runtime enum mapping and constrained position reconciliation.
   - Python collector tests passed, including position-filter mode, enum metadata capture, quarantine and source-error behavior.
   - Local isolated D1 migration, MT5 history evidence immutability, and Runner lifecycle event evidence immutability checks passed.
   - No remote D1 operation or deployment occurred.


21. Raw position close-time evidence:
   - The constrained position reconciler now exposes `closeTimeMsc` from the final source exit deal without converting it to UTC.
   - UTC normalization remains explicitly blocked until the MT5 history timestamp basis is empirically verified.
   - Latest CI run #316, ID `47998570954`, success: https://github.com/wareshgold/nexora-platform/actions/runs/47998570954
