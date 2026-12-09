# MT5 History Independent Evidence Plan — 2026-12-09

Status: RESEARCH ONLY — no source-completeness attestation, timestamp-basis attestation, collection authorization, or reporting approval.

## 1. Purpose

Record the independent-source review after the MT5 history snapshot validator was implemented. This document separates (a) what published sources actually say, (b) what community discussion suggests, (c) what can be cross-checked empirically, and (d) what remains unproven for the exact OtetGroup-MT5 terminal/package runtime.

No collector, Runner, terminal, local history file, database, Worker, Outbox, Telegram, or production configuration is changed by this document.

## 2. Source review

### 2.1 Official Python API documentation

MetaQuotes documents `history_deals_get(date_from, date_to, group=...)` as returning all deals falling within the specified interval. It documents the position-filtered form, named-tuple results, and `None` as an error result. The example prints the package author/version and raw deal records.

The page does not explicitly define:
- whether `date_from` / `date_to` are interpreted as UTC instants or broker-server wall-clock values;
- the returned time basis of `DEAL_TIME` / `DEAL_TIME_MSC`;
- whether the upper boundary is inclusive or exclusive, or its precision;
- a maximum response size, pagination/cursor, or truncation signal.

Official source: https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py

### 2.2 Official neighboring APIs are not interchangeable evidence

MetaQuotes documents `HistorySelect(from_date, to_date)` in the native MQL5 API as selecting a period of server time. The Python `history_deals_get` wrapper is a separate API surface. The native function documentation is useful context but does not, by itself, specify how Python datetime arguments are converted or how Python-returned deal epoch fields are encoded.

Official source: https://www.mql5.com/en/docs/trading/historyselect

MetaQuotes' Python bar/tick documentation discusses UTC-aware request datetimes. Those statements must not be transferred to historical deal fields without a deal-specific specification.

### 2.3 Community evidence is corroborative, not authoritative

In the MQL5 forum thread opened on 2026-09-19, a moderator later states that the same distinction applies to the whole API: use UTC in request parameters while returned data are broker-server time. The moderator does not provide a formal MetaQuotes specification or support-ticket reference in the thread. The original question also asks about the upper boundary; the cited replies do not resolve its inclusivity or precision.

Source: https://www.mql5.com/en/forum/516531 (see posts #7 and #9).

A separate moderator discussion about tick APIs reports broker-server time in returned data. It concerns tick APIs, not a formal deal-specific guarantee, and is not substituted for a history-deal specification.

Source: https://www.mql5.com/en/forum/516958

Conclusion: the community evidence makes broker-server output a credible hypothesis, but it is not enough to change the collector's `UNVERIFIED_PRESERVE_RAW` label or to convert `time` / `time_msc`.

## 3. Diagnostic cross-check now implemented

The read-only collector now calls `history_deals_total(date_from, date_to)` for the exact same UTC-aware datetime objects supplied to `history_deals_get(date_from, date_to)`. It compares the returned integer with the raw length of the unfiltered `history_deals_get` result, before exact-symbol filtering.

The immutable collector envelope records:
- raw `apiReturnedRowCount`;
- `historyDealsGetCapturedAtUtc`;
- `historyDealsTotalDiagnostic.status` (`MATCH`, `MISMATCH`, `SOURCE_ERROR`, `CALL_EXCEPTION`, `INVALID_RESULT`, or `API_METHOD_UNAVAILABLE`);
- `apiTotal`, raw `historyDealsGetReturnedCount`, and signed `difference` when available;
- the count observation timestamp and immediate `last_error()` evidence when the count API returns `None`.

This is deliberately diagnostic-only at the collector boundary: it does not change the collector's `OK_EMPTY` / `OK_WITH_ROWS` status and never sets `complete=true` or a source-completeness attestation. The downstream collector snapshot adapter blocks a `MISMATCH`, an invalid count result, or internally inconsistent count evidence. A count API error or unavailable method remains explicitly visible and cannot establish completeness.

The comparison uses the raw API row count, not the filtered XAUUSD count. Equal counts are only an internal consistency observation because both functions may share the same terminal history state and omission behavior.

## 4. Additional limitations and independent count semantics

MetaQuotes also documents `history_deals_total(date_from, date_to)`, which returns a deal count for a specified interval. This creates a possible independent consistency check against the raw length returned by `history_deals_get` for the exact same request bounds:

- preserve the exact request values and timezone-aware representation;
- call both APIs with identical bounds;
- compare `history_deals_total` with the raw API row count before symbol filtering;
- preserve both results and their retrieval timestamps in the immutable evidence bundle;
- block on any mismatch, API error, or inconsistent repeat.

Official source: https://www.mql5.com/en/docs/python_metatrader5/mt5historydealstotal_py

Important limitation: the two functions may share underlying terminal history state and implementation. Equal counts do not prove that the terminal has every eligible source deal, that both functions are free of the same omission, or that late corrections cannot occur. The count check can detect some mismatches; it cannot mint `SOURCE_COMPLETENESS_ATTESTED`.

The cross-check is implemented as a diagnostic observation only; it is not an accepted completeness rule.

## 5. Required exact-runtime evidence

Before any empirical test, the evidence manifest must bind:
- exact broker server namespace and privacy-safe account fingerprint;
- exact terminal executable identity and build;
- exact MetaTrader5 Python package version (`mt5.__version__`) and package/runtime identity;
- collector source commit and SHA-256;
- exact symbol, query bounds, request timezone representation, and retrieval timestamps;
- raw response bytes, byte length, SHA-256, API row count, filtered XAUUSD row count, and quarantined rows;
- both `history_deals_get` and (if separately approved) `history_deals_total` results;
- the independent reference used to test timestamp meaning and its uncertainty;
- repeated-snapshot manifests and observed additions/removals/payload changes.

Do not record raw account login, passwords, API keys, bot tokens, or other credentials.

The current collector records terminal build but does not yet include the Python package version in its output envelope. That is a prerequisite gap for a version-pinned empirical result; it is not permission to connect to the active terminal.

## 6. Empirical protocol — requires separate operator authorization

No live collection or terminal observation is authorized by this plan. If separately approved later, perform the following in an isolated read-only session, with the active Runner and locked history files left untouched:

1. Capture terminal build, executable identity, Python package version, server namespace, account fingerprint, and collector source hash.
2. Record a UTC-aware request interval exactly as submitted. Preserve raw returned `time` and `time_msc`; do not convert them.
3. For the same bounds, capture `history_deals_total` and `history_deals_get` results. Compare counts before exact-symbol filtering. Any mismatch blocks.
4. Use already-existing, independently timestamped deal observations only. Do not create trades merely to test time semantics. Compare the same deal's raw `time` and `time_msc` against an independently established event time and contemporaneous server-time evidence. Record uncertainty and source provenance.
5. Repeat observations around known server-offset/DST regimes if historical conversion is required. A single current offset is not a historical offset series.
6. Test upper-bound behavior only when an independently identified deal lies exactly on the proposed boundary. Query adjacent windows and preserve every raw result. Do not infer inclusivity from ordinary non-boundary deals.
7. Capture repeated snapshots after a documented delay. Treat additions/removals/payload changes as observations requiring review; unchanged retrievals do not prove completeness.
8. Independently establish the full candidate position population from the account-period source data. A list of positions derived only from Runner events or a preselected position-ID set is insufficient.

If an independent event-time reference, exact boundary fixture, source-side completeness guarantee, or truncation rule cannot be obtained, the corresponding attestation remains false.

## 7. Deterministic acceptance matrix

| Question | Current evidence | Current disposition |
|---|---|---|
| Request argument basis | Official Python page is not explicit; moderator says UTC request | Preserve UTC-aware request arguments; no deal-specific source attestation |
| Returned deal `time` / `time_msc` basis | No explicit official Python deal-field definition; moderator says broker-server time | Unverified; preserve raw values |
| Upper boundary | No official precision/inclusivity statement found | Unresolved; do not assume half-open source semantics |
| Response cap / pagination / truncation | No documented cap, cursor, or truncation signal found | Unverified; no completeness attestation |
| Independent count comparison | Official `history_deals_total` exists | Candidate diagnostic only; equal counts are not proof |
| Late corrections / history refresh | Not ruled out by reviewed docs | Repeat snapshots and correction policy required |
| Full position discovery | Cannot be proven by per-position queries alone | Requires account-period population discovery evidence |

## 8. Gate decision

- Keep `returned_timestamp_basis=UNVERIFIED_PRESERVE_RAW`.
- Keep `historyTimeBasisVerified=false`.
- Keep `historySnapshotComplete=false`.
- Keep report readiness and publication gates unchanged.
- Do not introduce server-offset arithmetic, a guessed UTC conversion, upper-bound convention, row cap, pagination rule, or inferred source completeness.
- Any later change must be based on exact-runtime evidence, separately reviewed and bound to immutable raw exports.

This is an evidence plan, not a source attestation or authorization to run a live probe.
