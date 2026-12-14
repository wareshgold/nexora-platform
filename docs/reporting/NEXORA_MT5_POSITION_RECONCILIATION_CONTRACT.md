# MT5 position reconciliation — constrained first pass

Implementation: `src/reporting/mt5-position-reconciliation.mjs`.

This first reconciliation pass accepts only a complete position-filtered `history_deals_get(position=...)` export with:
- exact XAUUSD-family symbol;
- exact requested `position_id` on every deal;
- no quarantined rows;
- complete runtime enum metadata captured from the installed MetaTrader5 Python package;
- broker `volume_step` metadata.

It maps source enums using [NEXORA_MT5_DEAL_ENUM_SEMANTICS_SOURCE_MAP.md](NEXORA_MT5_DEAL_ENUM_SEMANTICS_SOURCE_MAP.md) and reconciles ordinary entry-in/add plus opposite-direction entry-out volume in broker volume-step units. Multiple entry fills and multiple partial exits are supported. Gross profit is the sum of source `profit` fields for the closed position; commission, swap, and fee are retained separately and are not subtracted from gross.

Explicit blockers:
- `DEAL_ENTRY_INOUT` reversal;
- `DEAL_ENTRY_OUT_BY` close-by;
- canceled buy/sell deal types;
- same-millisecond ordering ambiguity;
- missing/contradictory position identifiers, timestamps, enum values, or volume-step alignment;
- incomplete position-filtered history or any quarantined row.

For these cases, the result is `REVIEW_REQUIRED`, `UNCLASSIFIED`, or `BLOCKED`; it never guesses closure. Open residual volume is not counted as a completed position.

This is not a full daily/weekly aggregator. It does not calculate pips, infer TP1/TP4 reach, Risk Free, final trailing exit, or customer-facing SL/TP outcomes. It does not send Telegram messages or write D1. All fixtures are synthetic and non-canonical.

Source references:
- [MQL5 history_deals_get](https://www.mql5.com/en/docs/python_metatrader5/mt5historydealsget_py): position filter returns all deals matching `DEAL_POSITION_ID`.
- [MQL5 Deal Properties](https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties): deal type, entry, reason, position ID, volume, price, profit, commission, swap and fee semantics.
- [MQL5 Position Properties](https://www.mql5.com/en/docs/constants/tradingconstants/positionproperties): position identifier persists through a netting reversal, so reversal is intentionally excluded from this first-pass position-counting policy.
