# Local MT5 gold history collector

This tool is read-only. It connects to the already-installed MetaTrader 5 terminal only when explicitly run and calls only terminal/account/symbol metadata and `history_deals_get`. It never places, modifies, cancels, or closes trades.

## Requirements

- Windows host with the MetaTrader5 Python package already installed in the Python environment used to run the collector.
- An already logged-in terminal. The collector does not accept or store broker passwords.
- Exact expected broker server and exact broker symbol, including suffix.
- A privacy-safe account fingerprint. Either pass a precomputed `sha256:<64 lowercase hex>` value or set `NEXORA_ACCOUNT_FINGERPRINT_KEY` to a user-managed secret of at least 32 UTF-8 bytes. With the HMAC key set, the collector derives a stable fingerprint from server + account login in memory; the login is never written to the JSON output or logs. Never commit the HMAC key.
- UTC epoch bounds. Maximum query span is eight days.

## PowerShell example

Set the HMAC key from your approved local secret store in the current PowerShell session; do not paste the real value into a shared terminal transcript or commit it:

```powershell
$env:NEXORA_ACCOUNT_FINGERPRINT_KEY = '<your-local-secret-at-least-32-bytes>'

$from = [DateTimeOffset]::Parse('2026-12-01T00:00:00Z').ToUnixTimeSeconds()
$to   = [DateTimeOffset]::Parse('2026-12-02T00:00:00Z').ToUnixTimeSeconds()

python .\scripts\reporting\collect_mt5_history_readonly.py `
  --terminal-path 'C:\Program Files\Otet Group MT5 Terminal\terminal64.exe' `
  --expected-server 'OtetGroup-MT5' `
  --symbol 'XAUUSD.ecn' `
  --from-epoch-utc $from `
  --to-epoch-utc $to |
  Set-Content -Encoding utf8 .\mt5-history-export.json
```

The example writes a local JSON export only. It does not upload or persist anything to Cloudflare D1.

## Output contract

- `OK_EMPTY`: valid empty history response.
- `OK_WITH_ROWS`: one or more exact-symbol deal rows returned.
- `SOURCE_ERROR`: initialization, identity, metadata, or history API failure. In particular, `history_deals_get() is None` is never converted to an empty result.
- Raw `time`, `time_msc`, deal enums, prices, volumes and money fields are preserved. Returned timestamp basis remains explicitly unverified.
- Query completeness remains `UNVERIFIED_SOURCE_QUERY_LIMITS`; a valid API response is not automatically proof that the broker returned every matching deal.
- The account login is excluded. Only server namespace, HMAC/precomputed account fingerprint, and account currency are exported.
- The collector does not infer TP1, TP4, risk-free, trailing, SL, win/loss, position completion, or P/L aggregates.

## Protected ingestion route

The Worker route helper is in `src/reporting/mt5-history-admin-route.mjs`. Register `createGoldReportingAdminRoutes()` in `createNexoraWorker({ adminRoutes })` or set `enableGoldReportingIngest: true`. It is disabled by default and requires the existing Cloudflare Access + NEXORA Admin session + CSRF checks. Only owner and operations_admin roles are allowed. The route records a constrained security audit event.

The Python collector currently emits the compatible JSON envelope; it does not perform HTTP upload. No route is active on a deployed Worker by this code change alone.
The protected route accepts at most 250 deals per request; larger exports must be split into bounded, non-overlapping or deliberately overlapping chunks (the D1 store deduplicates exact repeats).

## Safety

Do not use an unverified time basis to convert raw deal timestamps into Tehran report days. Do not use the raw history rows as customer outcome classifications. Do not run this collector against another account/server without explicitly changing the expected server and fingerprint namespace.

## Upload an existing JSON export (explicit, separate action)

The uploader does not connect to MT5. It reads an export file already produced by the collector and posts it to the exact protected Admin route over HTTPS. It does not publish Telegram messages.

The Cloudflare Access application must separately be configured to accept the intended service token, and the Admin session must be valid. The operator supplies secrets only through the current process environment:

```powershell
$env:NEXORA_REPORTING_ACCESS_CLIENT_ID = '<Cloudflare Access service-token client ID>'
$env:NEXORA_REPORTING_ACCESS_CLIENT_SECRET = '<Cloudflare Access service-token secret>'
$env:NEXORA_REPORTING_SESSION_COOKIE = '<value of __Host-nexora-session cookie>'
$env:NEXORA_REPORTING_CSRF_TOKEN = '<matching Admin CSRF token>'

python .\scripts\reporting\upload_mt5_history_export.py `
  --input .\mt5-history-export.json `
  --worker-url 'https://<your-worker-origin>'
```

Do not place these values in command-line arguments, source files, GitHub Actions logs, or committed configuration. The uploader uses the Cloudflare Access service-token headers, Admin session cookie and CSRF token; it refuses non-HTTPS URLs and redirects. It makes no automatic retries. If the process stops mid-upload, rerunning the same export is safe at the raw-deal evidence layer because identical deal payloads are deduplicated.

Each request contains at most 250 deals and is byte-bounded below the Worker 2 MiB body limit. A valid server response of HTTP 207 is reported as `PARTIAL`, not as a complete reporting dataset. The collector currently marks query completeness unverified, so successful ingestion still does not establish that every matching broker deal was collected. Exit codes: 0 accepted, 3 partial/incomplete, 2 failed.

## Persian Telegram presentation renderer

`src/reporting/persian-gold-message-renderer.mjs` provides pure HTML renderers for the Persian XAUUSD signal, lifecycle updates, and public/VIP daily and weekly report templates. The functions return `{ text, parseMode: "HTML" }`; they do not send Telegram messages or enqueue Outbox items.

The renderer accepts already validated presentation view models. It preserves supplied numeric strings, including RR1–RR4 target **prices**, and does not calculate prices, pips, gross P/L, win rates, or hypothetical 0.01-lot USD. Missing required signal target prices fail closed. Optional report values are omitted when unavailable. Dynamic values are HTML-escaped and output is limited to Telegram's 4096-character message bound.

Run the focused tests with:

```bash
node --test tests/reporting/persian-gold-message-renderer.test.mjs
```

This renderer is not wired to MT5 collection, lifecycle classification, D1, Worker routes, publication Outbox, Attempt Ledger, or Telegram delivery. Four-destination routing remains later work.

## English Telegram presentation renderer

`src/reporting/english-gold-message-renderer.mjs` mirrors the Persian renderer's six presentation functions: initial signal, lifecycle update, public/VIP daily report, and public/VIP weekly report. It uses the same view-model field names and preserves all supplied values verbatim. It does not calculate RR prices, pips, P/L, win rates, or lifecycle outcomes and does not send or enqueue Telegram messages.

Focused tests:

```bash
node --test tests/reporting/english-gold-message-renderer.test.mjs
```

The English renderer is presentation-only and is not connected to MT5, D1, Worker routes, Outbox, Attempt Ledger, or Telegram delivery.


## RR1–RR4 source mapping

The audited V3.1 candidate stores one TP field configured at 4R, alongside theoretical Entry, SL and Risk. The generic source formatter has a stale literal `TP (1R)` label; the V3.1 candidate calculation and config establish that its numeric TP is 4R. Do not use that label as calculation evidence.

`src/reporting/gold-rr-price-projection.mjs` validates the source Risk against Entry/SL and the source TP against 4R. It derives RR1–RR3 from the owner's clarified display convention and preserves the source TP as RR4. `src/reporting/gold-signal-view-model.mjs` then maps only an XAUUSD-family source candidate into the Persian initial-signal renderer's view model.

These RR1–RR3 values are display price levels only. The source does not create separate broker TP orders for them, and their calculation does not prove a price touch, fill, partial close, or TP1 outcome. Do not connect this projection to lifecycle notifications without a separate approved touch/fill contract.


## Runner lifecycle event stream

`src/reporting/runner-lifecycle-event-adapter.mjs` is a pure adapter for structured Runner JSON events or newline-delimited JSON. It retains each accepted raw event, extracts explicit signal/order/position/deal identifiers, and quarantines malformed, unsupported, or non-XAUUSD events. `correlateRunnerLifecycleEvents()` groups records only through matching explicit identifiers; order and position namespaces are not joined merely because their numeric values match, and conflicting signal IDs produce an ambiguous group.

For a `TELEGRAM_DEAL_LIFECYCLE` record with an explicit BUY/SELL suffix in `signal_id` and numeric theoretical Entry/SL/TP, it exposes display-only RR1–RR4 prices through the existing projection. RR1–RR3 are not separate broker orders and this projection does not assert target touch/fill.

The adapter intentionally preserves MT5 enum fields (`entry`, `reason`, `type`, `state_code`) without assigning lifecycle meanings. It also preserves trail request evidence without treating it as proof of a broker read-back or Risk Free event. No D1, Worker, MT5, Telegram, Outbox, or publication integration is enabled.

Focused tests:

```bash
node --test tests/reporting/runner-lifecycle-event-adapter.test.mjs
```

## Durable Runner event evidence

The Runner event adapter now has an append-only D1 evidence layer: migration `0008_runner_lifecycle_event_evidence.sql`, `D1RunnerLifecycleEventEvidenceRepository`, and `ingestRunnerLifecycleEventExport()`. Exact replay is deduplicated by deterministic raw-event SHA-256 within the broker/server and account namespace; new snapshots remain separate rows. Explicit identifier graph lookup returns all linked raw events for a signal, or an ambiguous/no-link status without guessing. Local D1 immutability is validated in CI only. This repository is not yet exposed through a Worker route or connected to an uploader.

An Admin route for exported Runner events is implemented at `POST /admin/api/reporting/runner-events/ingest`. It is included only when `enableGoldReportingIngest: true` is explicitly supplied to the Worker factory and remains unavailable by default. The route requires the existing Admin authorization/session/CSRF middleware, bounded JSON input, D1 persistence, and an audit write. No deployment or remote D1 action has been performed.

## Extract an existing Runner log (no MT5 connection)

`extract_runner_lifecycle_events.py` reads an existing local Runner log and extracts complete JSON objects that carry a root `event` field. It supports concatenated pretty-printed JSON objects and compact JSONL embedded among ordinary log lines. The input file is never modified. The output is a separate JSON envelope containing the source file SHA-256, server/account namespace, raw event objects, and bounded quarantine evidence for malformed/truncated event objects.

The account fingerprint must be supplied as an already-created privacy-safe `sha256:<64 lowercase hex>` value. The extractor does not read an MT5 account login or derive an identity from it. Unknown event families and non-gold symbols are passed to the existing adapter and quarantined there; malformed event JSON makes the export partial. A partial extraction is never silently upgraded to complete.

PowerShell 5.1 example (use a real, previously established fingerprint; do not paste it into shared logs):

```powershell
$log = 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\runner.log'
$out = Join-Path $PWD 'runner-lifecycle-events.json'
python .\scripts\reporting\extract_runner_lifecycle_events.py --input $log --output $out --server-namespace 'OtetGroup-MT5' --account-fingerprint 'sha256:<64-lowercase-hex>'
```

The example path is illustrative; point it at the actual structured event log. Do not assume every operational log contains a complete event stream. A nonzero exit code 3 means events were extracted but source records were quarantined; inspect the export before any upload. Exit code 2 means extraction failed and no usable export was produced.

## Upload an existing Runner event export (separate explicit action)

`upload_runner_lifecycle_event_export.py` reads only the separate JSON export and posts bounded batches to `POST /admin/api/reporting/runner-events/ingest`. It never opens MT5 or reads the source log. It uses Cloudflare Access service-token headers plus the Admin session cookie and CSRF token from the process environment. Redirects and automatic retries are disabled. HTTP 207 or any quarantine/conflict leaves the overall result PARTIAL; transport ambiguity stops the run without retry.

The route requires the Worker to be explicitly configured with `enableGoldReportingIngest: true`, an enabled Cloudflare Access application, a valid owner/operations_admin Admin session, and CSRF. This code change does not deploy or enable the route on any Worker.

```powershell
$env:NEXORA_REPORTING_ACCESS_CLIENT_ID = '<service-token-client-id>'
$env:NEXORA_REPORTING_ACCESS_CLIENT_SECRET = '<service-token-secret>'
$env:NEXORA_REPORTING_SESSION_COOKIE = '<Admin session cookie value>'
$env:NEXORA_REPORTING_CSRF_TOKEN = '<matching CSRF token>'
python .\scripts\reporting\upload_runner_lifecycle_event_export.py --input .\runner-lifecycle-events.json --worker-url 'https://<configured-worker-origin>'
```

Never put credentials in command-line arguments, files, source control, or terminal transcripts. Do not run this uploader until the intended Worker route and remote D1 migration have been separately reviewed and explicitly authorized. It does not publish Telegram messages.

**Fail-closed review rule:** the extractor retains unsupported event families and non-XAUUSD event objects in the local quarantine list, including their raw JSON. The uploader refuses any export with local quarantine or unsupported/non-gold events before making a network request. Review the source log and create a clean export before attempting upload. A server-side 207/conflict remains PARTIAL and is never reported as complete.

## Read one signal's stored Runner events

The Worker also exposes an opt-in, read-only Admin query at `POST /admin/api/reporting/runner-events/signal-query`. Supply `serverNamespace`, the privacy-safe `accountFingerprint`, and the exact `signalId`. The response distinguishes `LINKED`, `AMBIGUOUS`, `NO_LINK`, and `QUERY_LIMIT_EXCEEDED`. It returns raw linked events only; it does not infer a final outcome or calculate report metrics. The query requires Admin session/CSRF, is size-bounded, has a 5,000-row correlation guard, and writes a read-audit event.


## Collect the full deal history for one position

The collector also supports a separate read-only position-filtered query. Use it after an interval export identifies a candidate `position_id`. The official `history_deals_get(position=POSITION)` form returns all deals having that `DEAL_POSITION_ID`, regardless of the interval used by the initial discovery query:

- https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py

PowerShell example:

```powershell
python .\\scripts\\reporting\\collect_mt5_history_readonly.py `
  --expected-server 'OtetGroup-MT5' `
  --account-fingerprint 'sha256:<64-lowercase-hex>' `
  --symbol 'XAUUSD.ecn' `
  --position-id 67511907 |
  Set-Content -Encoding utf8 .\\position-67511907-history.json
```

Position mode is mutually exclusive with `--from-epoch-utc` / `--to-epoch-utc`. It validates that every returned deal carries the requested position identifier and exact gold symbol. Any mismatch is retained in `quarantinedRows` and makes the export incomplete. A `None` API result remains `SOURCE_ERROR`; an empty array remains a valid empty response.

The export records the installed MetaTrader5 package version and runtime enum constants alongside the raw deals. Numeric enum values are not hardcoded in NEXORA. This is the required input to the source-mapped deal semantics adapter. Position mode does not calculate position closure, P/L, pips, or customer-facing outcomes.
