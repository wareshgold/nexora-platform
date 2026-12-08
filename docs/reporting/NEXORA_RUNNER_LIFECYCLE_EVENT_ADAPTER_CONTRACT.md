# Runner lifecycle event adapter — source contract

## Purpose

The Runner already emits structured JSON lifecycle events. NEXORA consumes those events as source evidence; it must not recreate trading strategy logic or modify the Runner.

Implemented adapter:
- `src/reporting/runner-lifecycle-event-adapter.mjs`
- `tests/reporting/runner-lifecycle-event-adapter.test.mjs`

The adapter accepts either parsed event objects or newline-delimited JSON. It preserves every accepted raw event and quarantines malformed, unsupported, and non-XAUUSD records. A quarantined row makes the batch incomplete.

## Explicit source fields

The adapter exposes stable identifiers when present:
- `signal_id`
- `order`
- `position` or `position_id`
- `deal`

It retains the complete raw event, including `canonical:false`, timestamps, broker values, trailing response fields, and Telegram response evidence. Missing identifiers remain null; the adapter does not manufacture them.

Supported event families currently include:
- `PENDING_ORDER_LIFECYCLE`
- `PENDING_ORDER_EXPIRED`
- `TELEGRAM_DEAL_LIFECYCLE`
- `POSITION_LIFECYCLE`
- `TRAIL_UPDATE`
- `TRAIL_DEFERRED`
- `MT5_DEAL_HISTORY_QUERY_FAILED`

## RR display levels

When a `TELEGRAM_DEAL_LIFECYCLE` event supplies:
- a `signal_id` ending in explicit `BUY` or `SELL`;
- numeric `theoretical_entry`, `theoretical_sl`, and `theoretical_tp`;

the adapter calls the existing display-only RR projection. RR1–RR3 are derived from the Entry/SL risk distance and RR4 preserves the supplied theoretical TP after the existing 4R consistency check. The projected values are display metadata only.

This does not:
- create broker orders or partial closes;
- claim that a target was touched or filled;
- infer a TP1 event from a price snapshot;
- classify Risk Free activation, trailing exit, SL hit, or final position closure;
- calculate pips, gross profit, net profit, or report totals;
- send Telegram messages or write D1.

If the source TP does not satisfy the projection contract, the raw event is still preserved and the projection is marked unavailable.

## Lifecycle interpretation boundary

The adapter deliberately does not interpret MT5 numeric `entry`, `reason`, `type`, or `state_code` enums as business outcomes. Those raw values are preserved until the exact active Runner source mapping and lifecycle semantics are attested.

`TRAIL_UPDATE.success=true` and its retcode are preserved as request-response evidence; they are not by themselves a read-back proof of the stored broker SL or a named Risk Free event.

A `POSITION_LIFECYCLE` floating profit snapshot is not a realized close result. A `TELEGRAM_DEAL_LIFECYCLE` row is one deal event, not necessarily a completed position. Events sharing a `signal_id` or position identifier are linkable evidence, but this adapter does not yet resolve partial closes, reversals, close-by, or final closure.

## Sample mapping

For the supplied BUY event:
- signal: `XAUUSD.ecn:1796649540:BUY`
- theoretical Entry: `3770.97`
- theoretical SL: `3767.55`
- theoretical TP: `3784.6499999999983`
- derived display RR1–RR4: `3774.39 / 3777.81 / 3781.23 / 3784.65`

The RR prices are display levels only. The sample does not contain evidence that RR1, RR2, or RR3 was reached.

## Operational boundary

This is a pure read-only adapter. No Worker route is registered, no remote D1 operation is performed, no MT5 connection is opened, no Telegram message is sent, and no Runner source or configuration is changed. Production publication remains disabled pending lifecycle semantics, durable event ingestion, and report validation.

## Explicit event correlation

`correlateRunnerLifecycleEvents()` builds event groups only from matching explicit identifiers:
- same `signal_id`;
- same order ticket;
- same position identifier;
- same deal ticket.

Identifier namespaces remain distinct. An order ticket numerically equal to a position identifier does not link by itself. A source event that explicitly carries both order and position identifiers can bridge those namespaces. A single connected group containing multiple distinct signal IDs is returned as `AMBIGUOUS_SIGNAL_LINK`; no signal is selected. Groups without an explicit signal ID remain `UNLINKED`.

This is evidence correlation, not a claim that the grouped records describe a fully closed position. The algorithm does not infer relationships from timestamps, prices, magic numbers, numeric enum values, or coincidentally equal IDs.

## Durable raw event evidence

The append-only persistence layer is implemented in:
- `db/migrations/0008_runner_lifecycle_event_evidence.sql`
- `src/reporting/d1-runner-lifecycle-event-evidence-repository.mjs`
- `src/reporting/runner-lifecycle-event-ingestion-service.mjs`
- `tests/reporting/d1-runner-lifecycle-event-evidence-repository.test.mjs`

Each accepted raw event is serialized deterministically and SHA-256 hashed. Exact replay is idempotent within the server/account namespace; changed event snapshots are retained as separate evidence because their raw payload hash differs. A detected same-hash/different-payload condition is recorded in an append-only conflict table. The repository indexes explicit signal/order/position/deal identifiers and can retrieve the complete connected event group for a signal using the same strict identifier correlation rules. Ambiguous multi-signal groups return `AMBIGUOUS` and no event list is attributed to either signal.

Migration and immutability checks run only against isolated local D1 in CI. No remote migration has been applied. The repository/service are not registered in a Worker route and no upload endpoint is enabled.

## Opt-in Admin ingestion boundary

An Admin route is implemented at `POST /admin/api/reporting/runner-events/ingest` in `src/reporting/runner-lifecycle-event-admin-route.mjs`. It accepts an exported event array or JSONL string plus server/account namespace, enforces body and event-count bounds, persists through the append-only repository, and writes an Admin audit event. The Worker registers this route only when the existing `enableGoldReportingIngest: true` option is explicitly enabled. It remains disabled in the deployed Worker and no deployment or remote D1 operation has occurred.

## Local log extraction and explicit upload boundary

Two local-only tools now bridge an existing Runner event log to the opt-in Admin ingestion route:
- `scripts/reporting/extract_runner_lifecycle_events.py` extracts complete JSON event objects from concatenated pretty JSON or JSONL logs without connecting to MT5 or modifying the input. It emits source SHA-256, account namespace, raw events, and quarantine metadata.
- `scripts/reporting/upload_runner_lifecycle_event_export.py` uploads only a previously-created export, in bounded batches, to `POST /admin/api/reporting/runner-events/ingest`. It uses the same Cloudflare Access + Admin session + CSRF environment variables as the history uploader, disables redirects/retries, and stops on transport ambiguity.

Malformed/truncated source objects, unsupported event types, and non-gold records keep the batch partial/quarantined; no code path upgrades partial extraction to complete. The uploader does not connect to MT5, modify the Runner, or publish Telegram. It must not be used until the opt-in Worker route and remote D1 migration have been independently reviewed and explicitly authorized. The Worker route remains disabled unless `enableGoldReportingIngest: true` is set.

The extractor now classifies unsupported event families and non-XAUUSD objects into local quarantine while preserving their raw JSON. The uploader refuses any export containing local quarantine, unsupported event types, or non-gold symbols before opening a network request. This prevents a partial source log from being uploaded as a complete event stream. Server-side partial acceptance/conflicts remain PARTIAL.

## Read-only signal event query

The opt-in Admin route `POST /admin/api/reporting/runner-events/signal-query` reads one signal's explicitly correlated event group from the append-only evidence store. It returns `LINKED`, `AMBIGUOUS`, `NO_LINK`, or `QUERY_LIMIT_EXCEEDED`; ambiguous groups return no attributed events. The repository refuses to correlate when the account namespace contains more than 5,000 stored events, and the route bounds request/response sizes. The route requires the existing Admin session/CSRF middleware and writes a dedicated read audit action. It returns raw event evidence only; it does not calculate outcomes, pips, P/L, or publish messages.
