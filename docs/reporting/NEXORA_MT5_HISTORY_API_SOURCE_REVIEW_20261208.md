# MT5 History API Source Review — 2026-12-08

Status: RESEARCH EVIDENCE ONLY — no timestamp attestation, completeness attestation, or collection authorization.

## Scope

Review the published MetaQuotes Python API documentation and the available discussion about time semantics for `history_deals_get`. This note is intentionally limited to what those sources actually establish. It does not infer a production timestamp conversion, interval-boundary convention, pagination rule, or maximum response size.

## Findings

### 1. What the official `history_deals_get` page establishes

The MetaQuotes Python Integration reference documents these call forms:

- `history_deals_get(date_from, date_to, group=...)`: returns deals falling within the specified interval.
- `history_deals_get(ticket=...)`: filters by order ticket.
- `history_deals_get(position=...)`: returns deals matching `DEAL_POSITION_ID`.
- Return value is a named-tuple collection; `None` indicates an error, for which `last_error()` provides details.
- The page describes the interval form as a single call similar to the `HistoryDealsTotal` and `HistoryDealSelect` tandem.

The page does **not** state:
- an explicit maximum number of returned rows;
- a pagination/cursor mechanism;
- a truncation indicator;
- whether the upper interval bound is inclusive or exclusive, including its precision;
- a dedicated timestamp-basis definition for `DEAL_TIME` and `DEAL_TIME_MSC`.

Source: https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py

### 2. Official neighboring time documentation is not sufficient to attest deal timestamps

MetaQuotes' `copy_rates_range` and `copy_ticks_range` pages explicitly state that their bar/tick timestamps are UTC and that UTC-aware datetimes should be used for requests.

Those pages concern bars and ticks. They do not explicitly define the returned timestamp basis for historical deals. Their statements must not be silently transferred to `history_deals_get`.

Sources:
- https://www.mql5.com/en/docs/python_metatrader5/mt5copyratesrange_py
- https://www.mql5.com/en/docs/python_metatrader5/mt5copyticksrange_py

### 3. Community discussion reports a UTC-input / broker-server-output distinction, but is not an authoritative specification

An MQL5 forum discussion contains a moderator response stating that UTC should be used for request parameters while returned data use broker server time. The discussion also notes that the official documentation's broad timestamp wording is confusing and that the issue was reported to MetaQuotes.

This is useful corroborating research, but it is a forum statement, not a formal MetaQuotes API specification or a versioned guarantee for the installed terminal/package combination. It does not settle `history_deals_get` upper-bound inclusivity or precision.

Source: https://www.mql5.com/en/forum/516531

### 4. Implication for the current collector

The collector currently:
- constructs timezone-aware UTC `datetime` request arguments;
- labels request timezone as `UTC`;
- preserves returned `time` and `time_msc` without conversion;
- emits `returned_timestamp_basis=UNVERIFIED_PRESERVE_RAW`.

That is the correct fail-closed posture while the deal-specific output basis remains unverified. Do not change the label or convert timestamps based only on the neighboring rates/ticks documentation or forum discussion.

### 5. Completeness conclusion

The official phrase “return all deals falling within the specified interval” is useful API intent, but it is not enough by itself to rule out undocumented implementation limits, terminal history availability limits, server-side omission, or late corrections for the installed versions.

The documentation's reference to a single-call result, without a documented page/cursor or cap, does not prove that no internal cap exists. The structural validator must therefore continue to return `STRUCTURALLY_COVERED_UNATTESTED` at best.

## Safe next evidence

Without connecting to the active terminal, the next safe work is to extend synthetic tests and the evidence schema for an independent count/reconciliation observation if a suitable API is later approved. Any future empirical check must bind its result to exact terminal build, MetaTrader5 package version, account/server fingerprint, exact interval, exact symbol scope, raw export digest, and repeated retrieval observations.

A live collection or terminal observation is a separate operator-authorized action. This note does not authorize it.

## Decision

- Request arguments remain UTC-aware as currently implemented.
- Returned deal timestamp basis remains unresolved.
- Upper interval boundary semantics remain unresolved.
- No row limit, pagination, or truncation behavior is assumed.
- No source-completeness attestation is created.
- No report readiness or publication gate is relaxed.
