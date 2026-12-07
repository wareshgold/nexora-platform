# NEXORA Gold RR1–RR4 Price Projection — Source Audit

**Status:** Deterministic display projection; not an execution or strategy-rule change.
**Scope:** Existing XAUUSD V3.1 source snapshot audited for the current reporting branch.
**Source repository:** `wareshgold/xauusd-strategy-a`
**Source branch:** `fix/v31-deal-outbox-audit-recovery-20261205`

## 1. Exact source evidence

Inspected immutable source blobs:

| File | Blob |
|---|---|
| `scripts/run_sp2l_v3_1_xauusd_forward_test.py` | `5fe748639aa1ec45acb253dde887c677062a0217` |
| `scripts/sp2l_v3_1_rr4_act40_config.py` | `f547df5e83c36a17373e331d1cd55002806a3ce6` |
| `scripts/run_sp2l_author_replica_multi_symbol_forward_test.py` | `08438ea866be6d8a42caf6dbfef4e4efafb261be` |

Observed facts:

- V3.1 config declares `TP_R = 4.0`.
- Candidate source fields include `theoretical_entry`, `sl`, `risk`, `tp`, and `secondary_entry_2x`.
- BUY candidate TP is `entry + TP_R * risk`; SELL candidate TP is `entry - TP_R * risk`.
- Candidate risk is computed as Entry-to-SL distance: BUY `entry - sl`; SELL `sl - entry`.
- The candidate stores one `tp` field, not four broker TP fields.
- Wrapper passes `cfg.XAU_PIP_SIZE_PRICE` to the generic signal formatter; V3.1 config declares `XAU_PIP_SIZE_PRICE = 0.1`. The generic formatter computes its displayed risk-pip count as `candidate["risk"] / pip_size`.
- The generic formatter's literal label says `TP (1R)`, while the V3.1 config sets `TP_R=4.0`. This is a source presentation inconsistency; it does not change the candidate's actual TP calculation.
- Wrapper comment says its display convention is one pip = 0.10 price. This is evidence for that source formatter's convention only; it does not by itself establish every account/report aggregation or broker history time convention.

## 2. Owner-confirmed RR display meaning

The product owner clarified that RR1–RR4 are **price levels**, not ratio strings. Example: BUY Entry 3000, SL 2990, risk 10 -> RR1 3010, RR2 3020, and successive R-levels. The corresponding SELL levels move downwards.

This projection follows that explicit display definition:

- BUY RRn = Entry + n × Risk.
- SELL RRn = Entry − n × Risk.
- RR4 must agree with the source TP at 4R (within half a displayed price unit).
- RR4 output is formatted from the source TP value itself.
- RR1–RR3 are derived display levels; the source does not store separate TP1/TP2/TP3 order fields.

## 3. Important distinction: displayed level is not a broker execution

The source candidate places one TP value at 4R. This projection does not create partial take-profit orders, assert partial fills, or establish that RR1/RR2/RR3 were reached. It only supplies four price labels for the owner-approved signal presentation.

Therefore:
- Initial VIP message may display RR1–RR4 price levels.
- A later “RR1 reached” lifecycle notification is **not** proven by this projection.
- TP1 reached, price-touch versus deal-fill semantics, partial close behavior, and customer result classification remain separate unresolved gates.
- The stale generic source label `TP (1R)` must not be treated as evidence that the configured TP is 1R.

## 4. Fail-closed implementation

`src/reporting/gold-rr-price-projection.mjs`:
- accepts source Entry, SL, Risk, TP, direction and symbol display precision;
- verifies Risk against Entry/SL;
- verifies source TP against 4R;
- rejects malformed or inconsistent source candidates;
- formats RR1–RR3 from the owner-confirmed R-level convention;
- preserves source TP as RR4;
- does not connect to MT5, place orders, classify outcomes, calculate pips/P&L, or publish messages.

This is a presentation projection only. It does not make new execution geometry canonical and does not prove that the currently connected terminal runs the audited source bytes.

## 5. Remaining gates

- Attest the exact source/config bytes running on the connected local terminal before treating the mapping as runtime-proven.
- Verify broker symbol precision and pip convention against the live symbol metadata.
- Establish whether RR1 is a price-touch alert or requires a broker deal/fill, and define partial-close semantics.
- Keep lifecycle and reporting aggregation blocked until their independent source/time/position reconciliation gates are resolved.
