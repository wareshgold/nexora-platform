# NEXORA Gold signal evidence snapshot

## Purpose

`buildGoldSignalEvidenceSnapshot()` converts the result of the read-only Runner signal event query into one immutable, report-ready evidence object. It is an evidence projection only; it is not a lifecycle classifier or a performance calculator.

Implementation and tests:
- `src/reporting/gold-signal-evidence-snapshot.mjs`
- `tests/reporting/gold-signal-evidence-snapshot.test.mjs`

## Link status

The snapshot preserves the query status exactly:
- `LINKED`: requires at least one event and verifies that every returned raw event carries the requested exact `signal_id`.
- `AMBIGUOUS`, `NO_LINK`, and `QUERY_LIMIT_EXCEEDED`: must contain no events and produce an empty evidence snapshot.

The module never chooses one signal from an ambiguous connected event group.

## Source price separation

Price observations are retained with their original field names, values, event identity, and timestamp. Categories are presentation groupings only:

| Snapshot category | Source fields retained |
| --- | --- |
| Entry | `theoretical_entry`, `entry_price`, `price_open` |
| Stop loss | `theoretical_sl`, `sl` |
| Take profit | `theoretical_tp`, `tp` |
| Trailing stop | `old_sl`, `new_sl`, `proposed_sl`, `normalized_sl` |

No values are normalized, rounded, selected as the one true Entry/SL/TP, or overwritten by later observations. Broker and theoretical fields remain distinguishable through `sourceField`. Complete raw source events remain attached.

The snapshot preserves order, position, and deal identifiers in separate fields. It also retains the source `canonical` value without promoting non-canonical events into canonical strategy facts.

## Deliberately unresolved

The snapshot always sets:
- `lifecycleClassification: UNCLASSIFIED`
- `outcomeClassification: UNCLASSIFIED`
- `reportingEligibility: NOT_ESTABLISHED`

It does not infer pending fill, RR target reach/fill, Risk Free activation, final trailing exit, stop-loss outcome, completed position closure, pips, gross/net P/L, win rate, or report totals. A deal event remains a deal event, not proof of final position closure.

## Validation

Synthetic tests cover exact price preservation (including floating-point source values), broker/theoretical separation, distinct identifiers, trailing SL evidence, immutable output, ambiguous/no-link fail-closed behavior, empty linked groups, and cross-signal contamination.

This module does not connect to MT5, write D1, enable Worker routes, send Telegram messages, deploy code, or modify the Runner.
