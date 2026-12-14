# MT5 deal enum semantics — source mapping only

Implementation: `src/reporting/mt5-deal-semantics.mjs`.

The read-only MT5 collector now records the installed Python package version and the runtime values of the relevant enum constants in the export's terminal metadata. It does not hardcode numeric enum values. Missing constants make enum metadata partial.

The mapper uses those captured constants to identify:
- Deal types: BUY, SELL, BUY_CANCELED, SELL_CANCELED.
- Deal entries: position entry/add, exit, reversal, and close-by.
- Deal reasons: stop-loss activation reason, take-profit activation reason, stop-out reason, and Expert Advisor execution reason.

The symbolic meanings are documented by the official MQL5 Deal Properties reference:
- https://www.mql5.com/en/docs/constants/tradingconstants/dealproperties
- https://www.mql5.com/en/docs/constants/tradingconstants/positionproperties

MQL5 defines a deal as an execution record; `DEAL_POSITION_ID` links deals over a position's lifetime. It distinguishes entry-in, entry-out, reversal, and close-by. It also distinguishes a deal's execution reason, including SL, TP, and Stop Out. Those are source-level enum meanings, not proof of a NEXORA signal outcome.

The mapper deliberately returns `positionCompletion: NOT_DETERMINED` and `customerOutcome: NOT_DETERMINED`. It does not aggregate volume, resolve partial closes, determine whether a position is fully closed, or calculate any financial result. Reversal and close-by remain explicit source categories requiring separate position-accounting policy and fixtures.

The mapper refuses incomplete/missing/colliding enum metadata or unmapped raw values. Numeric meanings are sourced from the installed Python module metadata captured with the history batch, not assumed from memory or copied constants.
