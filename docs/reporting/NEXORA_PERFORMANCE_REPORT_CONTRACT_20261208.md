# NEXORA Performance Report Contract

Date: 2026-12-08
Status: RESEARCH / REPORTING CONTRACT — NOT A PERFORMANCE CLAIM OR PUBLICATION AUTHORIZATION

## Purpose

Define the minimum evidence and presentation standard for NEXORA's Persian and English strategy-performance reports. The objective is a credible, results-first public reporting format that can support customer acquisition without overstating what the underlying records prove.

This contract governs reporting and presentation only. It does not define trading rules, signal eligibility, order execution, fill semantics, or trade-outcome classification.

## Customer-facing language

- Use the product language **Strategy Performance Report** or **Gold Strategy Performance**.
- Headlines and promotional copy should focus on the reporting period and measured results, not internal infrastructure labels.
- Do not use "live", "demo", or "real" as promotional headline vocabulary.
- The report must still state, in plain language, what the figures represent and how they were obtained. Avoid wording or design that could reasonably make a historical model, research observation, or test-account record look like customer-account returns.
- Keep the detailed provenance classification in the underlying evidence record. Translate it into a concise, accurate methodology note in the published report.
- Never imply that a reader, subscriber, or customer earned the reported result unless that exact customer-account evidence exists and publication is authorized.
- No guarantees, projected returns presented as achieved results, cherry-picked periods, or unsupported superlatives.

## Required report identity

Every report must have:
- unique immutable report ID;
- instrument scope (XAUUSD only unless separately approved);
- reporting period start/end and timezone;
- generation timestamp in UTC;
- source system, strategy/version, and source commit/config identity where available;
- evidence snapshot ID and cryptographic digest;
- data source and price basis;
- methodology version;
- language pair identity (FA and EN must reference the same report ID and source snapshot).

## Minimum performance fields

Display only fields supported by reconciled evidence:
- number of eligible closed trades;
- gross and net P&L, with currency/unit and fee/swap treatment;
- win/loss/breakeven counts and win rate;
- maximum drawdown, with calculation basis and observation frequency;
- average and median realized R, only if R definition is source-confirmed;
- profit factor, only if profit/loss aggregation and costs are fully specified;
- equity/balance curve, only when the underlying time series is complete and reproducible;
- open/pending items separately from closed outcomes.

If a metric cannot be independently reproduced from the evidence snapshot, omit it or mark it unavailable. Do not estimate missing values.

## Metric admissibility gates

| Metric | Required evidence before publication |
|---|---|
| Trade count | Stable trade/signal identity and explicit inclusion/exclusion policy |
| Win rate | Frozen outcome classification and treatment of breakeven/partial outcomes |
| P&L | Authoritative realized cash-flow or price-based accounting source; costs and currency treatment |
| Drawdown | Complete ordered equity/balance series and frozen peak-to-trough method |
| R multiple | Source-confirmed initial risk anchor and realized outcome semantics |
| Profit factor | Reproducible gross profit/loss aggregation and cost policy |
| Equity curve | Complete ordered observations, timezone, missing-data policy, and source digest |

The unresolved XAUUSD Strategy A geometry, entry/fill, SL/TP touch, intrabar ordering, spread/gap, partial-close, and lifecycle semantics must not be silently resolved by the reporting layer. If those semantics affect a metric, that metric remains blocked.

## Data integrity and anti-selection controls

- Freeze the report period before calculating results.
- Include all eligible records in the period under a documented rule; do not remove losing trades or selectively omit inconvenient intervals.
- Preserve rejected, cancelled, expired, pending, and open records separately; do not count them as closed wins/losses.
- Deduplicate using source-owned stable identifiers, not display timestamps alone.
- Preserve raw source values and store normalized/display values separately.
- Record missing data, gaps, corrections, and exclusions with reasons.
- Re-run the report from the same immutable snapshot and verify identical output and digest.
- Keep Persian and English numerical values, dates, period boundaries, and report identity identical.

## Publication package

A release candidate consists of:
1. immutable evidence snapshot and digest;
2. machine-readable metrics output;
3. human-readable methodology note;
4. Persian report;
5. English report;
6. automated parity check for numeric fields and report ID;
7. human approval record naming the exact report ID and destination channels.

A performance report is independent of signal publication. A period with no eligible signal or no closed trade may still receive a factual activity/status report, but must not be dressed up as a positive performance result.

## Explicit non-goals

This contract does not:
- create or approve BUY/SELL signals;
- infer missing Entry, SL, TP, fill, or exit values;
- decide whether an OHLC touch constitutes a fill or outcome;
- establish canonical Strategy A rules;
- authorize Telegram sends, customer invitations, billing, production deployment, or trading;
- guarantee that historical or observed results will recur.

## Current blockers

1. Confirm which immutable source records are admissible for the first report.
2. Reconcile the reporting implementation branch against `develop` by dependency and migration order, not commit count.
3. Freeze outcome and P&L semantics from source evidence before enabling dependent metrics.
4. Verify reproducible report generation on an isolated fixture/snapshot.
5. Verify bilingual numeric parity.
6. Obtain owner approval for the exact report and publication destinations.

## Definition of done

A report is publication-ready only when its metrics can be regenerated from a frozen evidence snapshot, every displayed metric passes its admissibility gate, Persian and English values match exactly, the methodology note accurately describes the evidence, and the owner approves the exact report package.
