# NEXORA development snapshot — 2026-12-07

## Snapshot identity

- Repository: `wareshgold/nexora-platform`
- Branch: `feature/daily-weekly-gold-performance-20261207`
- Snapshot baseline commit: `bbf5eb91bddd9fba84b1ce38eca9eb55b170b8316a397ccd4eb5aa71b58ddb58`
- Current development commit: `f4280e0adbd0e7348e470602e6681851356166b59ea6b44607dbed0371fda3f5`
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
6. Tests and CI:
   - Adapter, repository, admin-route, collector, and uploader tests.
   - Isolated local D1 migration/immutability smoke in CI; no remote D1.
   - Latest previously validated workflow run at baseline: #206, run ID `47816287327`, success; 277 Node tests, 20 Python tests, local D1 smoke and immutability checks passed. The new end-to-end integration test file was added after that run; its CI result is still pending/unavailable and must not be represented as passed.

## Explicitly unresolved — do not infer

- Broker history timestamp basis and completeness.
- Approved Tehran-day boundary mapping from raw MT5 timestamps.
- Gold pip unit and aggregation convention.
- Partial close, reversal, close-by and multi-deal position reconciliation.
- Account-currency requirements and any USD display eligibility.
- Hypothetical 0.01-lot calculation methodology.
- TP1/TP4 structured mapping, risk-free evidence, final trailing-exit evidence and SL outcome classification.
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
