# NEXORA Gold Daily and Weekly Performance Reporting Contract

**Status:** Owner-directed product contract draft; source and calculation semantics are not yet implementation-approved.
**Branch:** `feature/daily-weekly-gold-performance-20261207`
**Scope:** Gold-only (`XAUUSD`) daily/weekly performance reporting and VIP signal lifecycle outcome updates.
**Timezone:** `Asia/Tehran`.
**Execution boundary:** Read-only MT5 history collection. No order placement, modification, closure, signal generation, or production publication is authorized by this document.

## 1. Owner-confirmed product decisions

The following decisions were explicitly provided by the product owner on 2026-12-07:

1. **Instrument scope:** Gold only. No other symbols are included in daily, weekly, or VIP performance reporting.
2. **Weekly period:** Monday through Friday. The week does not include Saturday or Sunday.
3. **VIP lifecycle messaging:**
   - At signal publication, state the entry, TP4, and SL.
   - If TP1 is reached, publish a TP1 outcome with the achieved pip amount.
   - If TP1 is not reached, but the existing approved management process has moved the position to risk-free and a final trailing exit is recorded, publish the final trailing result.
   - If the stop loss is reached, publish that the stop loss was hit.
   - The final classification must be based on auditable source events, not inferred from a chart or current market price.
4. **P/L basis:** Report gross profit before commission. Commission must not be deducted from the reported gross figure.
5. **Signal price display:** Display RR1, RR2, RR3, and RR4 as price levels, not ratio strings. The owner clarified the R-level convention with Entry 3000 / SL 2990 / Risk 10 => BUY RR1 3010, RR2 3020, etc. The audited V3.1 source stores Entry, SL, Risk and one TP at 4R; it does not store four separate broker TP fields. NEXORA's display-only projection may derive RR1–RR3 from source Entry/Risk and must preserve the source TP as RR4, after consistency checks. These derived levels are not evidence of partial broker orders or fills.
6. **Persian signal style:** Premium-trader; 🪙 immediately before `XAUUSD · طلا`; SELL uses 🔻; omit account type; include «رعایت مدیریت سرمایه الزامی است.»; display all four RR price levels.
7. **Risk Free update:** Current presentation choice is to show the Risk Free status together with the final trade result. This is revisable and does not define the source event semantics.
8. **Public daily detail:** Hybrid headline summary; no individual position rows. VIP daily/weekly may include detailed supplied breakdowns.
9. **Closing tone:** A short Persian closing line may combine professional observation and light local character, using reviewed text only.

These are product requirements. They do not define missing strategy geometry, the pip unit, exact risk-free/trailing rules, or broker-specific execution semantics.\n\n### 1.1 RR target source mapping (research implementation)\n\nThe inspected upstream V3.1 snapshot declares `TP_R=4.0`, computes candidate risk as Entry-to-SL distance, and stores one `tp` field. The V3.1 candidate calculation sets BUY TP to Entry + 4 × Risk and SELL TP to Entry − 4 × Risk. The generic formatter's literal `TP (1R)` label conflicts with that V3.1 configuration; the numeric candidate TP calculation is 4R. NEXORA does not use that stale label as source truth.\n\nThe presentation projection validates source Risk against Entry/SL and source TP against 4R, derives RR1–RR3 according to the owner's explicit display convention, and uses the source TP for RR4. It does not create intermediate orders or prove that RR1–RR3 were reached. Runtime byte attestation and RR1 touch-vs-fill semantics remain unresolved.

## 2. Product objective and separation of report types

NEXORA will produce reproducible performance summaries from completed, reconciled XAUUSD activity. It is a reporting and audit capability, not a signal generator or execution engine.

Keep these concepts separate:

- **VIP signal lifecycle outcome:** the outcome of a published signal under its recorded entry/TP/SL and approved management events.
- **MT5 account realized gross P/L:** the gross profit recorded by the connected account for eligible closed XAUUSD positions, before commission.
- **Hypothetical 0.01-lot equivalent:** a separately labelled calculation of what the recorded price movement would represent at 0.01 lot, in USD only if the account/profit-currency basis is verified.
- **Daily/weekly aggregate:** a deterministic aggregation of eligible records for the reporting interval.

Do not imply that a signal reference outcome is the same as every customer's personal account result. Do not imply that a hypothetical 0.01-lot amount was actually earned by every subscriber.

## 3. Reporting periods and schedule

### 3.1 Daily period

- Timezone: `Asia/Tehran`.
- Calendar interval: `[00:00:00, next day 00:00:00)` local Tehran time.
- Target generation time: immediately after the interval closes, at 00:00 Tehran time.
- Include only positions whose **confirmed final-close event** belongs to the interval, subject to the approved position aggregation policy.
- A report must remain pending/deferred when history completeness, timestamp interpretation, or position reconciliation is not proven. Do not publish a partial result as a complete daily report.

### 3.2 Weekly period

- Week starts Monday at 00:00 Tehran time.
- Week ends Friday at 24:00 Tehran time (the same instant as Saturday 00:00).
- Saturday and Sunday are outside the reporting week.
- The weekly report may be generated only after Friday has ended and the source history is complete and reconciled.
- Proposed generation point: Saturday 00:00 Tehran time. This is a scheduling proposal; operational scheduling must be separately configured and tested.

### 3.3 Time interpretation

MT5 history-deal timestamp semantics must be verified against the connected terminal and broker before production interval filtering. Preserve raw `time` and `time_msc` values. Do not silently assume that history-deal timestamps are UTC, broker-server time, or local Windows time.

Persist:
- raw source timestamp(s);
- verified source-time basis and evidence/version;
- normalized UTC instant, if conversion is validated;
- corresponding `Asia/Tehran` reporting instant;
- interval boundaries used by the report.

A timezone or offset ambiguity blocks finalization.

## 4. MT5 source collection: read-only boundary

The collector must read historical account activity and symbol/account metadata only. It must not submit, modify, or close orders or positions.

Candidate MetaTrader5 Python read APIs, subject to installed-package/version verification:

- `history_deals_get` — retrieve deal history for the requested interval;
- `history_deals_total` — cross-check history counts where supported;
- `symbol_info` — retrieve XAUUSD symbol metadata;
- `account_info` — verify account currency and non-secret account context;
- `terminal_info` — verify terminal state/context;
- `order_calc_profit` — calculate a hypothetical profit amount for a specified side, symbol, volume, and price pair.

Explicitly prohibited in this reporting collector:
- `order_send`;
- order/position modification or closure APIs;
- changing the selected account, terminal, broker server, or symbol configuration;
- reading, exporting, logging, or persisting passwords, tokens, or authentication secrets;
- silently attaching to a different terminal/account when the expected identity does not match.

A successful API call alone is not proof of complete history. A `None` history result is an error, not an empty trading day. A valid empty result is distinct and must be supported by explicit successful query evidence.

Official MQL5 references:
- https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py
- https://www.mql5.com/en/docs/python_metatrader5/mt5symbolinfo_py
- https://www.mql5.com/en/docs/python_metatrader5/mt5ordercalcprofit_py
- https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties

## 5. Instrument and account identity

- Reporting instrument allowlist is exactly XAUUSD.
- Broker-specific symbol aliases (for example, a suffix such as `.ecn`) must be explicitly mapped to the canonical gold instrument after inspection. Do not use a broad wildcard that could include non-gold instruments.
- Store the exact broker symbol observed in the source alongside the canonical instrument key.
- Verify the expected connected account/server identity on every collection run. Never silently switch accounts.
- The current deployment assumption is one connected MT5 account. This contract does not authorize multi-account collection.
- Account login values must be masked or represented by a non-reversible account fingerprint in report payloads and logs. Never expose credentials.

## 6. Source evidence and immutable collection snapshot

For each collected deal, retain the fields required to reconstruct the position and its economics, where available:

- deal ticket and order ticket;
- position identifier;
- exact source symbol;
- deal type and entry type;
- deal reason and magic number;
- raw `time` and `time_msc`;
- volume and price;
- gross profit;
- commission;
- swap;
- fee;
- source currency and relevant symbol metadata.

Also retain collection-level evidence:
- account fingerprint and broker/server identity;
- account currency;
- terminal and MetaTrader5 Python package versions;
- requested history interval and its time basis;
- collection start/end timestamps;
- query success/error state;
- returned record count and any independent count cross-check;
- deterministic source snapshot digest;
- collector and normalization version.

Do not discard raw source values after normalization. Do not store personal/customer data that is not required for the report.

## 7. Position reconstruction and completion

A deal is not automatically a completed trade. The system must reconstruct position lifecycle using broker-provided identifiers and entry/exit semantics.

Group and reconcile by at least account fingerprint, server, exact symbol, and position identifier. Test and explicitly handle:

- multiple entry deals and partial fills;
- partial exits and multiple closing deals;
- full closure after partial exits;
- close-by operations;
- reversal or in/out deal types;
- separate commission, fee, swap, balance, credit, or correction records;
- duplicate history retrieval;
- late-arriving or corrected history;
- missing or inconsistent position identifiers;
- a position that remains open at the end of the reporting interval.

Do not count a partially closed position as fully completed unless a separately approved reporting policy explicitly defines partial realization treatment. Do not allocate unattributed balance or fee records to positions by guesswork. Ambiguous records must be quarantined and must block a completeness claim when they could affect the aggregate.

The exact position aggregation policy (one row per fully closed position versus separately reported partial realizations) remains to be approved before implementation.

## 8. Pip calculation

The product requires pip-denominated results, but the pip unit for the broker's XAUUSD symbol has not yet been approved.

Do not equate any of the following with a pip without explicit confirmation:
- `point`;
- `digits`;
- `trade_tick_size`;
- a hard-coded decimal increment.

Before enabling pip totals:
1. inspect the actual broker symbol metadata;
2. define the canonical gold pip unit and price-difference convention;
3. specify rounding/precision;
4. define how multiple entries and partial exits are weighted;
5. define whether daily/weekly total pips are position-level sum, volume-weighted movement, or another owner-approved metric;
6. add synthetic fixtures with known expected results and reconcile them against actual read-only history.

Until these decisions are frozen, pip fields must be marked unavailable rather than fabricated.

## 9. Gross realized profit and hypothetical 0.01-lot USD equivalent

### 9.1 Actual gross realized P/L

The reported account P/L is gross before commission, as explicitly requested.

- Keep broker-reported `profit`, `commission`, `swap`, and `fee` as separate source fields.
- Do not subtract commission from the headline gross result.
- Do not silently combine swap or fee into gross profit. Whether they are separately displayed is a presentation decision; the gross field remains the broker's gross profit basis.
- Do not call gross P/L “net profit”.
- Validate the broker's meaning and currency for each source field before aggregation.

### 9.2 Hypothetical 0.01-lot amount

The user-facing line may state the hypothetical USD amount corresponding to 0.01 lot, but only after its calculation basis is validated.

Candidate calculation: use MT5 `order_calc_profit` for the actual symbol, side, 0.01 volume, and reconciled entry/exit prices. It returns an amount in account currency; verify `account_info.currency` and the returned calculation currency.

Rules:
- Show a dollar amount only when USD is the verified calculation/account currency.
- Never fetch, store, or display USD/IRR exchange rates for this feature.
- Never convert a non-USD account result into USD using an external FX rate.
- Label the value clearly as hypothetical, not actual account profit.
- Keep the 0.01-lot hypothetical gross amount distinct from costs; do not subtract commission.
- Do not assume that multiplying actual account P/L by a volume ratio is valid until volume, contract size, symbol calculation mode, and cost treatment are validated.
- Multiple entry/exit legs, partial closes, and reversals require a defined reconstruction and calculation method. Do not use a guessed average price.

If account currency or price reconstruction is uncertain, suppress the USD figure and explain that the amount could not be verified.

## 10. VIP signal lifecycle outcome contract

VIP signal messaging is a lifecycle, not a late publication of a historical trade as a new signal.

### 10.1 Initial signal

The initial signal message must identify:
- immutable signal ID;
- canonical instrument (gold only) and exact broker symbol where relevant;
- direction;
- entry instruction/price or entry range exactly as defined by the separately approved signal contract;
- TP4;
- SL;
- publication timestamp and timezone;
- versioned source/management policy reference.

No signal may be reconstructed from historical MT5 deals and published as if it were live.

### 10.2 Outcome events

The lifecycle must preserve ordered, timestamped, auditable events. The owner-confirmed outcome branches are:

| Condition supported by source evidence | VIP outcome |
|---|---|
| TP1 reached | Publish TP1 reached and the verified pip amount |
| TP1 not reached; approved management state confirms risk-free; a final trailing exit is recorded | Publish the final trailing result and verified pip amount |
| SL reached | Publish that stop loss was hit |
| Source evidence is incomplete, contradictory, or cannot distinguish the above | Do not publish a definitive outcome; keep pending/quarantined |

TP1, risk-free, trailing, and SL must be detected from the authoritative signal/position lifecycle records and reconciled execution history. A price touching a level on an incomplete candle feed is not, by itself, proof of an executed fill.

### 10.3 Unresolved VIP lifecycle details

The following are intentionally not invented by this contract and require source/owner resolution:
- whether TP2, TP3, and TP4 each generate separate progress messages or only a final TP4 outcome;
- the exact definition and evidence for “TP1 reached” (broker fill, signal-level price event, or another approved event);
- the exact existing rule/event that proves risk-free was set;
- the source field/event that defines the final trailing exit price and final trailing pip result;
- whether a risk-free stop-out should be reported as “risk-free exit” rather than SL;
- tie-breaking when TP/SL/trailing levels appear to be reached within the same source-time resolution;
- partial fills, slippage, spread, and differences between signal reference price and account execution price;
- how a signal maps to one or more MT5 positions/deals.

No new risk-free or trailing rule may be invented in the reporting layer. The reporting layer observes approved management events; it does not manage the trade.

## 11. Public and VIP daily/weekly channel presentation

Four logical destinations remain distinct:
- Persian public;
- Persian VIP;
- English public;
- English VIP.

All four renderings for a report period must use the same immutable numerical snapshot and report revision. Translation or formatting must never recalculate numbers independently.

### Public report

Concise, transparent summary:
- reporting period and timezone;
- XAUUSD only;
- eligible completed-position count;
- gross result in the verified account currency;
- total pips only when pip semantics are approved;
- clearly labelled hypothetical 0.01-lot USD equivalent only when verified;
- a short reviewed Persian/English fun line.

### VIP report

Includes the public headline figures plus a more detailed, privacy-safe breakdown:
- position/trade count;
- wins/losses/breakeven counts only after definitions are approved;
- per-position or per-signal outcome breakdown;
- TP1 / final trailing / SL lifecycle categories where supported;
- gross P/L and pips with clear definitions;
- the same hypothetical 0.01-lot USD line, subject to the same validation;
- a short reviewed fun line.

Do not expose account login, customer identifiers, credentials, or unnecessary raw broker data in either channel.

## 12. Fun/localized section

A light Iranian-style line may appear in daily or weekly public and VIP summaries.

- Maintain a reviewed, non-offensive Persian and English phrase bank.
- Select phrases deterministically from a stable report ID or period seed so retries do not produce a different message.
- Do not use jokes that imply guaranteed returns, encourage reckless leverage, or disguise a losing period.
- The fun line must not alter, obscure, or contradict the numerical result.
- If no suitable approved phrase exists, omit the line.

## 13. Completeness, idempotency, revisions, and delivery

- A report period is finalized only after history collection, time normalization, position reconstruction, and aggregate reconciliation pass.
- Use a deterministic report identity based on account fingerprint, canonical instrument, period boundaries, report type, and calculation/schema version.
- Persist the immutable source snapshot digest and calculation/rendering versions.
- Re-running an identical complete snapshot must not create a second logical report.
- If late/corrected source history changes a finalized period, create an explicit revision/correction with links to the superseded report. Never silently overwrite or resend a different result under the same report identity.
- Public/VIP Persian/English payloads must reference the same report revision.
- Before delivery integration, review compatibility with the repository's existing publication Outbox and Attempt Ledger. Do not create a parallel Telegram retry engine.
- Telegram delivery ambiguity must follow the existing send-response evidence contract. Do not blindly retry an ambiguous send.

This document does not authorize Worker integration, D1 migrations, remote database access, Telegram sends, or deployment.

## 14. Synthetic test matrix required before implementation acceptance

At minimum, create deterministic fixtures for:

1. Buy and sell XAUUSD completed positions.
2. Exact daily boundary at Tehran 00:00:00 (included/excluded on the correct side).
3. Monday start and Friday end weekly boundaries; Saturday/Sunday exclusion.
4. Broker timestamp basis/offset mismatch and daylight/timezone conversion behavior.
5. Valid empty history versus `None`/API error.
6. Duplicate history retrieval and stable snapshot digest.
7. Multiple entry deals and partial fills.
8. Partial exits followed by final closure.
9. Close-by and reversal/in-out.
10. Commission, swap, fee, and separate balance records.
11. Missing/ambiguous position identifiers and unattributed costs.
12. Open position at period end.
13. Late/corrected history and report revision.
14. Broker symbol suffix mapping and non-gold symbol exclusion.
15. Pip unit, rounding, and aggregate convention once approved.
16. Gross P/L that excludes commission and does not mislabel net.
17. USD account and non-USD account behavior; no FX conversion.
18. 0.01-lot calculation across buy/sell and supported contract modes.
19. VIP TP1 outcome and verified pip result.
20. VIP risk-free plus final trailing outcome.
21. VIP SL outcome.
22. Contradictory TP/SL/trailing event ordering and quarantine.
23. TP2/TP3/TP4 behavior after owner policy is defined.
24. Four destination renderings share identical numerical values.
25. Deterministic localized fun-line selection.
26. Outbox/Attempt Ledger compatibility and ambiguous Telegram send behavior.

## 15. Owner decisions still required before canonical calculation rules

Already confirmed: gold-only scope; Monday-Friday weekly interval; VIP outcome branches described in section 10; gross P/L before commission.

Still unresolved:
1. Canonical XAUUSD pip size and rounding convention for the broker's exact symbol.
2. Definition of total pips (simple sum, volume-weighted, or another explicit measure).
3. Position aggregation policy for partial closes and multiple entries.
4. Confirmation that the MT5 account currency is USD before any dollar label is enabled.
5. Exact method for hypothetical 0.01-lot calculation across multiple entry/exit legs.
6. Whether swap and fee are displayed separately alongside gross profit.
7. Weekly report delivery time (Saturday 00:00 Tehran is proposed, not yet operationally approved).
8. VIP TP2/TP3/TP4 progress/final-message behavior.
9. Exact evidence source for TP1 reach, risk-free activation, trailing finalization, and SL outcome.
10. Late-data correction and re-publication policy.
11. Public versus VIP per-position detail and privacy policy.

## 16. Acceptance gates and non-goals

Implementation must not proceed to production until all applicable gates pass:

- read-only source collection is proven and cannot submit or alter trades;
- expected terminal/account/server identity is verified;
- exact gold symbol mapping is frozen;
- MT5 deal timestamp basis is empirically verified;
- completed-position reconstruction is reconciled against terminal history;
- gross P/L and currency semantics are validated;
- pip unit and aggregation are owner-approved and fixture-validated;
- 0.01-lot hypothetical calculation is independently reconciled;
- daily and weekly Tehran boundaries pass deterministic tests;
- VIP lifecycle outcomes are supported by auditable events;
- four destination renderings share one immutable numerical snapshot;
- publication Outbox/Attempt Ledger integration is reviewed and fault-tested;
- real-history read-only reconciliation is completed before any send is considered.

Out of scope and not authorized:
- signal generation or retroactive signal publication;
- changes to the MT5 runner or trade-management rules;
- new risk-free, trailing, TP, SL, or pip geometry;
- non-gold instruments;
- USD/IRR conversion or storage;
- automated live execution;
- Telegram publication, D1 migration, Worker integration/deployment, or production cutover.

**Canonical rule warning:** This is a reporting contract draft. Unresolved geometry, fill semantics, execution behavior, and calculation conventions remain explicitly unresolved until confirmed from authoritative source evidence and approved.

## 17. Repository lifecycle source audit

A read-only audit of the existing lifecycle event evidence is maintained in [NEXORA_GOLD_LIFECYCLE_EVENT_SOURCE_AUDIT.md](NEXORA_GOLD_LIFECYCLE_EVENT_SOURCE_AUDIT.md).

That audit currently finds that TP1 reached, risk-free activation, final trailing exit, and customer-facing SL-hit classification are not yet proven by the inspected source evidence. Raw deal and trailing observations must not be promoted to those customer-facing outcomes without source and owner resolution.

This reference does not change the unresolved decisions in this contract and does not authorize a collector connection, Runner change, Worker/D1 integration, Telegram send, publication, or deployment.

## 18. Read-only MT5 history adapter boundary

The proposed raw-data acquisition boundary is specified in [NEXORA_GOLD_READ_ONLY_MT5_HISTORY_ADAPTER_SPEC.md](NEXORA_GOLD_READ_ONLY_MT5_HISTORY_ADAPTER_SPEC.md).

The adapter is limited to preserving broker-returned history-deal and account/symbol metadata. It must distinguish a valid empty history response from an API error, preserve raw timestamps and enum values, and must not classify TP1/TP4, risk-free, trailing, SL, win, or loss.

The adapter specification is design-only. Runtime attestation is still required before local collection. It does not authorize connecting to MT5, changing the runner, or publishing reports.


## 19. Source-mapped MT5 deal semantics and constrained position reconciliation

The read-only collector now records the installed MetaTrader5 Python package version and its runtime values for documented deal type, entry, and reason enum constants. NEXORA does not hardcode numeric enum values. Missing or colliding constants block semantic mapping.

The collector supports a separate `history_deals_get(position=POSITION_ID)` mode. The official Python integration reference specifies that this returns all deals whose `DEAL_POSITION_ID` matches the supplied position identifier. This avoids treating a bounded daily/weekly time-slice as the complete lifetime of a position:
- https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py

The first research reconciliation pass supports only ordinary `DEAL_ENTRY_IN` additions and opposite-direction `DEAL_ENTRY_OUT` exits, with multiple entry fills and multiple partial exits. It uses the broker's captured `volume_step` and requires a complete position-filtered export with no quarantined rows. It reports a completed position only when the reconciled remaining volume reaches zero.

Source semantics are taken from the official MQL5 references:
- https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties
- https://www.mql5.com/en/docs/constants/tradingconstants/positionproperties

The implementation deliberately blocks reversal (`DEAL_ENTRY_INOUT`), close-by (`DEAL_ENTRY_OUT_BY`), canceled trade deals, ambiguous same-millisecond ordering, missing enum metadata, and volume/identity conflicts. These cases are not guessed.

For a fully reconciled ordinary position, gross profit is the sum of the broker's deal `profit` fields. Commission, swap, and fee remain separate; commission is not subtracted from gross. If any deal profit is missing, the gross amount is unavailable. An open residual volume is not counted as a completed position.

This is still a research-only first pass. The owner has not yet approved the final policy for partial realizations versus one row per fully closed position. The module does not calculate pips, hypothetical 0.01-lot USD, win/loss, TP1/TP4 reach, Risk Free, trailing exit, or customer-facing SL/TP outcomes. It is not connected to daily/weekly aggregation or Telegram publication.
