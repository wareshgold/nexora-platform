# NEXORA Gold Reporting — Lifecycle Event Source Audit

**Status:** Read-only repository/source-document audit. Research evidence only; no reporting lifecycle semantics are approved by this document.
**Branch:** feature/daily-weekly-gold-performance-20261207
**Scope:** Evidence available in the repository for linking an existing gold VIP signal to broker lifecycle observations and classifying TP1, risk-free, trailing, and SL outcomes.
**Production impact:** None. No MT5 connection, Runner change, Worker change, D1 access/migration, Telegram send, or publication was performed.

## 1. Executive finding

The repository contains a useful historical source audit and synthetic lifecycle fixtures, but the evidence is **not sufficient to implement definitive VIP outcome messages**.

The source-observed event families include:

- PENDING_ORDER_LIFECYCLE: broker order snapshots and raw order state;
- PENDING_ORDER_EXPIRED: an expiry/cancellation attempt plus its result;
- TELEGRAM_DEAL_LIFECYCLE: broker deal observations with deal/order/position identifiers and deal economics;
- POSITION_LIFECYCLE: position snapshots, including floating fields;
- TRAIL_UPDATE: trailing-stop modification observations.

The inspected source marks these observations canonical=false. They are evidence records, not approved customer lifecycle statuses.

**Current outcome readiness:**
- TP1 reached: **NOT PROVEN**.
- Risk-free activated: **NOT PROVEN**.
- Final trailing exit: **NOT PROVEN**.
- SL hit: **NOT PROVEN AS A CUSTOMER STATUS**; a closing deal is observable, but the required reason-code and signal-level mapping is not frozen.
- Completed-position gross P/L: **POTENTIALLY RECONSTRUCTABLE**, subject to full history collection, broker timestamp validation, position reconciliation, and the aggregation decisions in the reporting contract.

No missing meaning is inferred in this audit.

## 2. Repository evidence inspected

The following existing files were reviewed on this branch:

1. docs/signals/V31_LIFECYCLE_SOURCE_MAPPING.md
2. docs/signals/V31_LIFECYCLE_EVENT_IDENTITY_AUDIT.md
3. docs/signals/SP2L_V31_SOURCE_EVENT_AUDIT.md
4. docs/signals/V31_LIFECYCLE_SIGNAL_LINK_CONTRACT.md
5. docs/signals/V31_DEAL_DELIVERY_BOUNDARY_AUDIT.md
6. docs/signals/V31_GATEWAY_RESULT_PUBLICATION_GATE.md
7. docs/signals/SIGNAL_PUBLICATION_CONTRACT.md
8. docs/signals/SIGNAL_PUBLICATION_TIMING_DECISION.md
9. tests/fixtures/signals/v31-lifecycle-source-observations.json
10. src/signals/v31-lifecycle-signal-link-gate.mjs and its tests.

The source audit documents identify the inspected upstream source snapshot as repository wareshgold/xauusd-strategy, V3.1 wrapper blob 5fe748639aa1ec45acb253dde887c677062a0217, and imported runner/config snapshots recorded in the referenced audit. These references establish what was inspected at that snapshot; they do **not** prove that a currently running local terminal/runner uses the same bytes or configuration.

## 3. Observed evidence matrix

| Reporting question | Existing source observation | What it can support now | What remains unproven |
|---|---|---|---|
| Existing signal identity | A source signal key is recorded as symbol:trigger_time:direction; metadata can be associated through linked order IDs | A candidate correlation proposal for an already-existing signal | Namespace, collision/retention policy, and production source approval |
| Pending order | Raw broker order ticket, state name/code, setup/done times, position ID, volume and prices | Preserve an order snapshot; reconcile against broker history | A customer-facing pending/filled status from a snapshot alone |
| Fill | Deal ticket, order ticket, position ID, entry/reason codes, volume and price | Preserve broker deal evidence | Full-fill status, average fill, remaining volume, or partial-fill aggregation |
| Closing deal | Deal entry/reason fields, price, volume, profit, commission, swap and related identifiers | Input to position reconstruction and gross-P/L reconciliation | Whether one deal closes the whole position, or how partial closes/reversals/close-by are classified |
| Position state | Position ticket, type, volume, open/current price, SL/TP and floating profit | Operational snapshot only | Realized result or final close; floating profit is not realized P/L |
| Trailing modification | Old/new SL, TP, success result, retcode, completed-bar time and broker constraints | Evidence that a trailing modification was attempted and its recorded result | Risk-free activation semantics; final trailing exit price/result |
| Cancellation/expiry | TTL age and cancellation result are recorded separately | Cancellation outcome can be checked | TTL elapsed alone does not prove cancellation |
| Deal event identity | Broker deal ticket is the strongest observed source record key | Candidate source identity within a separately approved account/server namespace | Global uniqueness; account/server/source namespace is not yet approved |

## 4. Outcome-by-outcome assessment

### 4.1 TP1 reached

**Finding: NOT PROVEN.**

The inspected source audit describes deal records and theoretical levels when linked, but the inspected candidate field list does not establish a distinct TP1 field or an authoritative TP1 event. The reporting contract requests TP4 in the initial signal, but this does not define TP1 geometry or the event that means TP1 was reached.

A deal reason code, a price touch, or a trailing update must not be relabelled as TP1 without:
- the exact immutable signal record and its approved TP1 value;
- a source-confirmed mapping between that signal and the broker position/deal;
- an approved rule distinguishing a broker fill from a market-price touch;
- explicit treatment of partial fills and multiple closing deals.

Until those inputs exist, do not publish a TP1 outcome or pip amount.

### 4.2 Risk-free activation

**Finding: NOT PROVEN.**

The source records trailing-stop modification attempts with old/new SL and a result/retcode. The available audit does not establish that any particular SL value or successful modification means the position was moved to risk-free.

Do not infer risk-free from:
- an SL being changed;
- an SL being moved near entry;
- a floating P/L value;
- a later close at or near entry.

The exact approved management event and the source fields that prove it must be identified from the authoritative source implementation and owner-approved semantics.

### 4.3 Final trailing exit

**Finding: NOT PROVEN.**

A TRAIL_UPDATE is a stop-modification observation, not a final exit. A final trailing result would require at least:
- a previously established, approved risk-free/trailing state for the same signal-position link;
- a broker-confirmed closing deal or other approved finalization event;
- a verified closing price and reconciled quantity;
- an unambiguous link to exactly one existing signal;
- a frozen rule for calculating the reported pip amount.

The repository evidence does not yet establish this chain end to end.

### 4.4 Stop loss hit

**Finding: CLOSING DEAL EVIDENCE EXISTS; CUSTOMER STATUS MAPPING NOT PROVEN.**

The source audit identifies deal reason/entry codes and closing deal economics. However, the inspected repository-level mapping does not freeze the broker-specific reason-code interpretation, precedence where multiple events occur, or mapping to the original signal's SL.

Before using the wording “SL hit”, prove:
- the exact MT5 deal type/entry/reason values for this broker;
- that the deal is an exit/close rather than an entry or partial realization;
- the exact source signal and position link;
- that the exit corresponds to the approved original/current SL under the approved management policy;
- how simultaneous or same-resolution TP/SL/trailing events are handled.

Until then, retain the raw deal and reason code without customer-facing classification.

### 4.5 Gross realized P/L

**Finding: RAW INPUTS ARE OBSERVED; POSITION AGGREGATION IS STILL OPEN.**

The audited deal event exposes profit, commission, swap, and a net field. The reporting contract requires gross profit before commission. A future collector should use the broker history source records as the accounting input, preserve each component separately, and never substitute a deal-notification payload or floating position profit for a reconciled completed-position ledger.

The source audit explicitly leaves partial closes, multiple entry deals, close-by, reversal/in-out, and final-close semantics unresolved. Therefore no completed-position count or aggregate should be labelled complete until those cases are reconciled.

## 5. Correlation and identity constraints

Existing repository evidence establishes important fail-closed constraints:

- A bare deal ticket is not globally namespaced; broker/server/account/source identity must be included in any future identity contract.
- Order marker order_ticket:state_name is a state-suppression marker, not an immutable event ID.
- Position marker POSITION:position_ticket:sl:tp is not a complete snapshot identity.
- Multiple linked orders carrying signal metadata are ambiguous; the current “first metadata record” behavior is not an approved priority rule.
- A lifecycle observation may link only to exactly one existing signal. Zero links defer; multiple or malformed links quarantine.
- The existing pure link gate intentionally returns lifecycleStatus=null and publishNotification=false for every accepted raw link.

Consequently, a raw observation link is not permission to produce a VIP outcome message.

## 6. Reporting collector boundary

The eventual performance collector must be independent of the notification outbox and must remain read-only.

Candidate source inputs:
- MT5 history deals for the exact reporting interval and/or reconciled position identifiers;
- exact account/server identity and currency;
- exact broker symbol metadata;
- immutable signal/source metadata where available;
- raw lifecycle observations only as supplemental evidence.

It must not:
- call order submission, modification, or close APIs;
- treat Telegram delivery as proof of a broker event;
- treat an outbox row as an accounting record;
- treat a position snapshot's floating profit as realized P/L;
- infer TP1, risk-free, trailing, or SL status from chart appearance or current market price;
- generate a new signal from a historical deal;
- switch account or terminal identity silently.

A valid empty history response must remain distinct from an API error/None. Raw timestamps must be preserved until the broker-time basis is empirically verified.

## 7. Required source-resolution work before lifecycle implementation

1. Re-open the exact upstream source blobs referenced by the existing audits and verify the relevant functions/fields against the current approved source snapshot.
2. Confirm whether the connected MT5 account/terminal is actually running that exact source/version; do not assume the historical audit matches the current runtime.
3. Trace the exact producer and payload for every TRAIL_UPDATE, including the success/retcode semantics and whether a separate durable state records risk-free activation.
4. Inspect the actual signal metadata stored for the initial signal and determine whether TP1 exists as a source-owned field. If not, leave TP1 unresolved; do not calculate it.
5. Trace broker deal reason/entry constants for the exact broker/account and build raw synthetic fixtures from documented constants plus separately verified observations.
6. Establish the exact position-close reconciliation policy, including partial close, close-by, reversal, multiple entries, and multiple signal links.
7. Empirically verify raw MT5 history timestamp basis for this terminal/server.
8. Only after the above, propose a deterministic mapping table for owner review. Do not implement customer-facing status normalization before approval.

## 8. Synthetic test cases required after source resolution

- TP1 level absent from signal metadata → no TP1 classification.
- TP1 level present but only a price touch exists → no executed-fill classification unless that event type is approved.
- Multiple entry deals linked to one position.
- Partial close followed by final close.
- Closing deal reason unknown or unsupported.
- Risk-free SL modification attempted but rejected.
- Risk-free SL modification succeeds but no separately approved risk-free semantic exists.
- Trailing modification succeeds followed by no close.
- Trailing modification succeeds followed by a closing deal with ambiguous reason.
- SL and TP evidence within the same source-time resolution.
- Multiple linked signals for one position → quarantine.
- Missing signal link → defer.
- Position snapshot has floating profit but no closing deal → no realized P/L.
- History API error/None versus valid empty history.
- Duplicate deal retrieval and late/corrected history.
- Same deal ticket in different account/server namespaces.
- Raw timestamp collision and broker-time offset mismatch.

## 9. Current decision

**No VIP outcome classifier or customer-facing lifecycle message is ready to implement.**

The safe next engineering deliverable is a read-only source adapter specification and synthetic source fixtures after the exact source/runtime snapshot and unresolved event semantics are verified. Until then, the report collector may be designed around raw MT5 deal/account/symbol metadata, but must not emit definitive TP1, risk-free, trailing, or SL categories.

This audit is research-only. It does not authorize MT5 connection or collection, Runner changes, Worker/D1 integration, Telegram sends, signal publication, deployment, or production cutover.

## 10. Direct upstream source inspection addendum

After the repository-document review, the exact upstream files referenced by the existing audit were fetched from branch fix/v31-deal-outbox-audit-recovery-20261205 and inspected directly:

| File | Blob SHA |
|---|---|
| scripts/run_sp2l_v3_1_xauusd_forward_test.py | 5fe748639aa1ec45acb253dde887c677062a0217 |
| scripts/sp2l_v3_1_rr4_act40_config.py | f547df5e83c36a17373e331d1cd55002806a3ce6 |
| scripts/sp2l_trailing_rules.py | ed04e19fdcb5b1d9e1c737ce3dc75840c75212b3 |
| scripts/sp2l_trailing_state.py | ee45c12ed1bac6831fa6e5be8bcfb4064d7c5623 |
| scripts/sp2l_tracked_deal_history.py | ea2d1da30f85085ab01a61bccfe2bb7625d0f36f |

This is direct source inspection of those immutable blobs, not verification of the current local runtime.

### 10.1 Trailing state is not a risk-free state

The wrapper's trailing path:
- evaluates the latest completed M1 bar;
- persists a favorable price extreme associated with symbol, magic, direction, entry, position time, and last completed bar time;
- checks the source's trailing activation predicate against that favorable extreme;
- calculates a proposed new SL and validates broker placement constraints;
- submits an SL/TP modification request;
- records TRAIL_UPDATE with old_sl, new_sl, attempt number, success and retcode.

The separate trailing-state schema persists the favorable extreme and its identity fields. It does not persist a risk-free-activated boolean or a named risk-free lifecycle event. The inspected wrapper and trailing modules contain no risk_free or break_even identifier.

Therefore, the existence of a favorable excursion, activation threshold, or successful TRAIL_UPDATE does not prove that the position entered an owner-defined risk-free state. This conclusion is limited to the inspected source blobs; it is not a statement about every possible external or later runtime component.

The TRAIL_UPDATE success field is computed from the SLTP request result (retcode equals TRADE_RETCODE_DONE). The event does not itself contain a subsequent broker read-back proving the final stored SL. Treat it as a recorded successful modification response, not as a final position outcome.

### 10.2 TP1 is absent from the inspected signal/config schema

The inspected config Candidate dataclass contains direction, trigger_time, theoretical_entry, sl, risk, tp, secondary_entry_2x, and symbol. The inspected config exposes TP_R and one tp field; it does not declare a TP1 field. The wrapper's inspected source contains no TP1/tp1 identifier.

This proves only that TP1 is not represented in these inspected files. It does not authorize deriving TP1 from TP_R, risk, or any other field. TP1 remains unresolved until an authoritative source field/event and owner-approved meaning are found.

The config also contains a research-specific XAU pip display constant. It is not automatically the NEXORA reporting pip unit and must not be imported into the reporting contract without separate approval.

### 10.3 Deal observations are not complete-position outcomes

For each collected deal, the wrapper records the broker deal ticket, order, position, entry code, reason code, an entry-price value, deal price as exit_price, profit, commission, swap, and a computed net field. The wrapper identifies an entry using the broker's DEAL_ENTRY_IN constant; non-entry deals require an established position entry price before the event is emitted.

The source event is still emitted per deal. This path does not, by itself, prove that a non-entry deal is the final close of the full position. The source code also selects the first linked order metadata record found when attaching a signal ID; multiple metadata candidates therefore remain ambiguous and must be quarantined.

The history helper is scoped to tracked order/position identifiers and can query by linked position. This is useful evidence for lifecycle recovery, but it is not a substitute for the reporting collector's full-interval history completeness and independently reconciled position accounting.

### 10.4 Updated source-resolution conclusion

Direct source inspection strengthens the earlier findings:
- TP1: no TP1 field/event in the inspected wrapper/config files; **NOT PROVEN**.
- Risk-free: no named risk-free state/event in the inspected trailing modules; **NOT PROVEN**.
- Final trailing exit: TRAIL_UPDATE is a modification response, not a closing deal; **NOT PROVEN**.
- SL hit: raw deal reason and price exist, but the broker-specific reason-to-SL mapping and final-close reconciliation are not approved; **NOT PROVEN AS A CUSTOMER STATUS**.

Do not implement or publish these outcome categories based on the inspected source alone.

### 10.5 Initial target label is not source-confirmed as TP4

The inspected candidate schema exposes a single field named tp and the config exposes TP_R=4.0. That is not sufficient, by itself, to approve a customer-facing TP4 label.

The existing source audit records a formatter inconsistency: the generic signal formatter labels the target line “TP (1R)” while the inspected V3.1 config declares TP_R=4.0. Therefore:
- do not reuse the existing rendered Telegram signal text;
- do not infer a customer TP4 label from the field name tp alone;
- require an explicit structured-field-to-customer-label mapping and a fixture that rejects the formatter mismatch;
- preserve the raw source tp value and its source/config version until the mapping is owner-approved.

This is an additional block on initial VIP message rendering, separate from the unresolved TP1 outcome.
