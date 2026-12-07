# NEXORA development snapshot — 2026-12-07

## Snapshot identity

- Repository: `wareshgold/nexora-platform`
- Branch: `feature/daily-weekly-gold-performance-20261207`
- Snapshot baseline commit: `bbf5eb91bddd9fba84b1ce38eca9eb55b170b8316a397ccd4eb5aa71b58ddb58`
- Current development commit: `e7557431a072dbb056e674644246dd3e53ff957cf3d5c5e2e234f6cdcd8c3394`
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
8. Tests and CI:
   - Existing adapter, repository, admin-route, collector, uploader, and ingestion integration tests remain.
   - New renderer test suite: `tests/reporting/persian-gold-message-renderer.test.mjs`.
   - RR projection and signal view-model suites: `tests/reporting/gold-rr-price-projection.test.mjs`, `tests/reporting/gold-signal-view-model.test.mjs`.
   - RR source audit: `docs/reporting/NEXORA_GOLD_RR_PRICE_PROJECTION_SOURCE_AUDIT.md`.
   - Workflow run #210, ID `47821298112`, success; includes the new renderer tests, reporting/security suites, Python collector tests and isolated local D1 checks.
   - Workflow run #209, ID `47821287492`, success for renderer implementation before the test-file commit.
   - No remote D1 or production deployment.

## Current Persian presentation milestone

Owner-reviewed design decisions and first implementation are recorded in:
- `docs/reporting/NEXORA_PERSIAN_GOLD_MESSAGE_PRESENTATION_CONTRACT.md`
- `docs/reporting/NEXORA_GOLD_DAILY_WEEKLY_PERFORMANCE_REPORT_CONTRACT.md`

The current renderer is presentation-only. It must not be connected to the customer publication Outbox until the unresolved source and calculation gates below are completed. English parity is not yet implemented.

## Explicitly unresolved — do not infer

- Broker history timestamp basis and completeness.
- Approved Tehran-day boundary mapping from raw MT5 timestamps.
- Gold pip unit and aggregation convention.
- Partial close, reversal, close-by and multi-deal position reconciliation.
- Account-currency requirements and any USD display eligibility.
- Hypothetical 0.01-lot calculation methodology.
- Runtime attestation of audited source/config blobs.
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

Next: obtain a fresh CI execution for the newly added integration suite; then audit actual Worker factory registration and prove the route remains opt-in/disabled by default. Do not infer that a helper route is live merely because route-level tests pass. Keep calculations and lifecycle classification out of scope until source semantics are approved.
