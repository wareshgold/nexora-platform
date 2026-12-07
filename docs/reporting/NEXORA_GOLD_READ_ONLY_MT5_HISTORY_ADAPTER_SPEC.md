# NEXORA Gold Reporting — Read-Only MT5 History Adapter Specification

**Status:** Design specification only; not implemented or connected to a terminal.
**Branch:** `feature/daily-weekly-gold-performance-20261207`
**Purpose:** Define the smallest safe raw-data boundary for a future XAUUSD daily/weekly performance collector.
**Authority:** MT5 Python API field definitions and the upstream lifecycle source audit. This document does not approve trading-outcome semantics.
**Side effects:** None. This specification authorizes no terminal connection, order operation, history collection, Worker/D1 access, Telegram send, publication, or deployment.

## 1. Design decision

The first collector component shall be a **read-only raw history adapter**. Its job is to acquire and preserve broker-returned observations, not to decide whether a trade was a TP1, TP4, SL, risk-free, or trailing win.

The adapter shall expose three distinct results:

1. `OK_WITH_ROWS` — the history API returned one or more rows.
2. `OK_EMPTY` — the history API returned a valid empty result.
3. `SOURCE_ERROR` — the history API returned `None` or the call failed; preserve the source error code/message where available.

An empty interval is not a source error. A source error must never be converted into an empty report.

## 2. Read-only API allowlist

The initial adapter may call only:

- `mt5.initialize` — establish a terminal API session when explicitly authorized for a local probe;
- `mt5.shutdown` — close that API session;
- `mt5.terminal_info` — inspect terminal metadata;
- `mt5.account_info` — inspect account metadata;
- `mt5.symbol_info` — inspect symbol metadata;
- `mt5.history_deals_get` — retrieve broker history deals for a bounded interval or exact position identifier;
- `mt5.last_error` — capture API error context.

This is a proposed allowlist, not permission to connect now. The collector must not call order placement, order modification, position close, pending-order cancellation, or any trading API.

## 3. Raw deal record — preserve, do not normalize

For each returned deal, preserve the broker-returned values without reinterpretation. The source record should include, when exposed by the installed MT5 Python package:

- deal ticket;
- order ticket;
- position identifier;
- deal time and millisecond time;
- deal type;
- deal entry classification;
- deal reason;
- magic number;
- symbol;
- volume;
- price;
- profit;
- commission;
- swap;
- fee;
- comment;
- external identifier.

The adapter must not rename a raw enum into a customer outcome. Store both the original numeric value and, if the installed package exposes a symbolic constant name, the exact constant name resolved from that installed package. If no verified symbolic name is available, preserve the numeric value and mark the name unresolved.

Do not drop zero-valued fields. Do not round source prices, volumes, timestamps, or money values at ingestion. Do not substitute absent fields with invented defaults.

## 4. Query completeness and interval boundaries

- Request an explicitly bounded interval; preserve the exact requested start/end values and their timezone/offset representation.
- Preserve the raw returned `time` and `time_msc` values.
- Do not assume the history-deal timestamp basis is UTC merely because other MT5 APIs document UTC behavior.
- The terminal/server time basis must be empirically verified against known terminal observations before converting deals into Tehran reporting days.
- Record the exact query interval, retrieval time, terminal build, Python package version, symbol, and result state.
- If the source returns `None`, capture `last_error` immediately and stop that collection attempt.
- Pagination is not assumed: record the exact number of rows returned and the requested interval. If the API or terminal imposes a limit, the collector must detect and document the limit before claiming completeness.

## 5. Identity and deduplication

A deal ticket alone is not accepted as a globally unique reporting key.

A future composite identity must include verified account/server/source namespace plus the broker deal ticket. The account number must not be written to ordinary logs or public reports. If stable local correlation is required, use a one-way keyed digest under an explicitly managed local secret; do not invent a hash key or expose raw credentials.

Preserve order ticket and position identifier separately. They are related identifiers, not interchangeable keys.

Duplicate retrieval of the same deal must be idempotent at the raw evidence store. Conflicting payloads for the same namespaced deal key must be quarantined for reconciliation, not overwritten silently.

## 6. Account and symbol metadata

Capture the following account metadata needed to interpret accounting units:

- broker/server name;
- account currency;
- account trade mode;
- terminal build and connected state;
- a privacy-safe account fingerprint, not the raw login number.

Capture symbol metadata for the exact requested gold symbol:

- exact symbol name;
- digits;
- point;
- trade tick size;
- trade tick value;
- contract size;
- volume minimum, maximum, and step when available;
- trade calculation mode when available.

Do not assume the symbol is named `XAUUSD`; broker suffixes are possible. Do not infer pip size from digits, point, or tick size. Do not show a dollar sign unless the account currency is verified as USD. No FX conversion is in scope.

## 7. Position accounting is a later, separate layer

The adapter returns raw deal rows. A separate reconciliation layer must later resolve:
- entry and exit deals;
- multiple entry deals;
- partial closes;
- close-by;
- reversal / in-out;
- multiple closing deals;
- corrections or late history;
- one position associated with zero, one, or multiple candidate signals.

Until a deterministic, owner-approved position reconciliation policy exists, the adapter must not calculate completed trade counts, win/loss counts, or final per-position results.

Gross profit before commission must be computed only after a complete position ledger is reconciled. Preserve profit, commission, swap, and fee separately. The exact gross/net formula and treatment of swap/fee remain subject to the reporting contract and owner approval.

## 8. Lifecycle status firewall

The raw adapter must not emit any of these fields:
- `tp1_reached`;
- `tp4_reached`;
- `risk_free_activated`;
- `trailing_exit`;
- `sl_hit`;
- `win` / `loss`.

It may preserve raw deal reason/entry values and raw stop-modification observations as evidence. Customer-facing classification remains blocked by the findings in `NEXORA_GOLD_LIFECYCLE_EVENT_SOURCE_AUDIT.md`.

A price touch is not automatically an execution. A stop-modification response is not a final close. A non-entry deal is not automatically the final close of the full position.

## 9. Minimum acceptance tests before local use

1. Valid empty history response → `OK_EMPTY`, zero rows, no fabricated error.
2. API returns `None` → `SOURCE_ERROR`, error captured, no empty report.
3. One deal row → all supported raw fields preserved exactly.
4. Zero-valued commission/profit/fee → zeros retained.
5. Missing optional field → absent/null with explicit source-presence marker; no guessed value.
6. Duplicate deal in overlapping interval queries → one namespaced raw record, duplicate retrieval evidence retained.
7. Same deal ticket under different account/server namespaces → distinct records.
8. Conflicting duplicate payload for one namespaced deal key → quarantine.
9. Same position with multiple entry and exit deals → raw rows retained; no premature trade classification.
10. History timestamp fields → preserved unchanged; no assumed UTC/Tehran conversion.
11. Broker symbol suffix → exact symbol preserved; no normalization to a guessed alias.
12. Unsupported/unknown reason or entry code → retained as raw value; no customer status emitted.
13. Adapter module import and execution → no order, modify, close, cancel, Telegram, HTTP, Worker, or D1 side effects.

## 10. Runtime attestation remains a prerequisite

This specification does not prove which runner or terminal build is currently active on the user's machine. Before any local collection is authorized, a separate read-only attestation must establish:
- exact terminal executable/build and connected server identity;
- privacy-safe account fingerprint and currency;
- exact broker symbol name and metadata;
- installed MetaTrader5 Python package version;
- exact runner source commit/hash and relevant config hash;
- whether the running process actually loaded those exact files;
- whether the runtime and inspected upstream source snapshot match.

If any item is unavailable or mismatched, mark the runtime as **UNATTESTED** and do not proceed to collection.

## 11. References

- MetaTrader 5 Python `history_deals_get`: https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py
- MetaTrader 5 Python `symbol_info`: https://www.mql5.com/en/docs/python_metatrader5/mt5symbolinfo_py
- MetaTrader 5 Python `account_info`: https://www.mql5.com/en/docs/python_metatrader5/mt5accountinfo_py
- MetaTrader 5 Python `terminal_info`: https://www.mql5.com/en/docs/python_metatrader5/mt5terminalinfo_py
- MetaTrader 5 deal properties: https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties
- Internal source evidence: `NEXORA_GOLD_LIFECYCLE_EVENT_SOURCE_AUDIT.md`

**Current decision:** Raw read-only adapter design is sufficiently constrained for synthetic contract tests. Runtime attestation and owner-approved position accounting are still required before any local data collection or customer-facing report calculation.
