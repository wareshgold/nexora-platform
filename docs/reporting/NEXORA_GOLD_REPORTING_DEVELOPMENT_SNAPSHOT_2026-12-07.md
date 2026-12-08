# NEXORA development snapshot — 2026-12-07

## Snapshot identity

- Repository: `wareshgold/nexora-platform`
- Branch: `feature/daily-weekly-gold-performance-20261207`
- Snapshot baseline commit: `bbf5eb91bddd9fba84b1ce38eca9eb55b170b8316a397ccd4eb5aa71b58ddb58`
- Current development commit: `9a9e93217bb8eda34cb02167f92d33d9a420818e54cc4182550408b0442dc21e`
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
