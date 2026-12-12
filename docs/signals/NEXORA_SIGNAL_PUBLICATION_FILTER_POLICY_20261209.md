# NEXORA Signal Publication Filter Policy

**Status:** Owner-confirmed business policy; isolated deterministic research implementation.  
**Branch:** `research/signal-publication-filter-policy-20261209`  
**Scope:** Channel eligibility filtering only. No production routing or delivery is enabled.

## 1. Product boundary

A NEXORA signal is informational content for subscribers who make their own trading decisions. It is not a command to mirror the Runner's account execution. A separately contracted managed-account service may connect a customer's account to the Runner; that account's actual execution and result must be reported independently from the informational signal result.

The filter does not issue BUY/SELL decisions, change strategy rules, calculate entry/SL/TP, or manage trades.

## 2. Owner-confirmed channel policy

### VIP

- Register every valid signal.
- Preserve the complete signal reference and its verified lifecycle/outcome history.
- Do not filter VIP records by profit or loss threshold.
- An unresolved outcome remains visible as pending/unclassified rather than being omitted.

### Public channels

- Publish daily aggregate performance with all results represented, including losses larger than 40 pips. The daily report must not hide or remove an outcome because it fails the individual-publication threshold.
- Publish an individual profitable result only when verified result is strictly greater than 30 pips.
- Publish an individual losing result only when its absolute loss is strictly less than 40 pips.
- Results exactly +30 pips or -40 pips do not qualify for individual publication.
- Other results remain represented in the daily aggregate and in the full VIP record.

### RR outcome rule

- RR1, RR2, RR3, and RR4 are the signal's achieved outcome levels.
- Preserve the highest verified RR level reached.
- Once RR1 has been verified as reached, a later return to the original stop-loss price or a later stop-loss observation must not replace the signal result with a stop-loss outcome. The later observation may remain in raw evidence, but it does not rewrite the signal result.
- If RR2 is verified, record RR2; likewise for RR3 and RR4.
- This is the informational signal outcome policy. It does not prescribe how a subscriber should manage their personal trade and does not assert that a connected Runner account achieved the same result.

## 3. Per-signal best-outcome resolution

Implementation: `src/signals/signal-best-outcome-resolver.mjs`

- Events are grouped strictly by their own `signalId`; interleaved events for another signal cannot change this signal's result.
- Interim favorable excursions (for example, +10 pips) are not final outcomes and do not outrank a verified TP milestone.
- The highest verified RR level (RR1–RR4) is retained, independent of event arrival order.
- A later verified stop-loss observation never downgrades an already verified RR result.
- If no RR milestone exists, a verified stop-loss event may establish the loss result.
- Conflicting evidence at the same highest RR or conflicting stop-loss evidence is marked `AMBIGUOUS`.
- Missing terminal evidence remains `UNCLASSIFIED`; no result is invented.
- The resolver consumes already-verified event facts and does not establish source semantics, infer fills, calculate pips, or derive RR reach.

Example: signal `3000` reaches +10 pips, then RR1, then RR4. Signal `3001` may independently hit stop loss between those events. Final records remain `3000 = RR4` and `3001 = LOSS`; neither signal changes the other's outcome.

## 4. Deterministic filter contract

Implementation: `src/signals/signal-publication-filter.mjs`

Input is an already-resolved signal record with a `verifiedOutcome`. The filter requires:
- outcome status `VERIFIED`;
- a supported outcome kind (`RR_REACHED`, `RISK_FREE`, or `LOSS`);
- source evidence references;
- an identified pip convention;
- a finite, signed result-pips value;
- RR level 1–4 for an RR outcome.

The filter returns independent decisions for:
- `vip`: always eligible for every valid signal;
- `publicIndividual`: includes only a signal that reached TP1 or higher (`RR_REACHED`). A risk-free result or a stop loss is excluded;
- `publicDailyReport`: always retains the result for aggregate completeness;
- `quarantine`: flags missing, ambiguous, contradictory, or invalid outcome data.

This module consumes verified outcome facts. It does not detect RR reach, infer a fill from price touch, calculate pip results, choose an authoritative Entry/SL/TP, or reconcile broker deals. The caller must not set `status: VERIFIED` without an independently validated source/evidence resolver.

## 5. Explicit unresolved source gates

The repository's existing RR price projection derives RR1–RR3 display levels from Entry/Risk and preserves source TP as RR4. It does not prove that any RR level was reached. The existing evidence snapshot intentionally leaves lifecycle and outcome classifications unclassified.

Before connecting this filter to real signal events, separately resolve and test:
- authoritative source event proving RR1/RR2/RR3/RR4 reached;
- whether "reached" is a source-defined price touch or broker fill (do not assume);
- authoritative signal-to-order/position linkage;
- exact XAUUSD pip convention and signed result-pips calculation;
- ordering, duplicate, late, and contradictory lifecycle events;
- source/environment/version attestation.

The filter must fail closed for individual public result posts when these gates are unresolved. VIP signal registration and daily aggregate completeness must retain the underlying record without inventing an outcome.

## 6. Non-goals and safety

- No Telegram send, Outbox insertion, delivery attempt, Worker route, or Admin approval call.
- No remote or production D1 migration.
- No Runner/MT5 modification or connection.
- No public/VIP channel publication.
- No strategy, RR geometry, order, fill, or execution semantics are changed.
- No customer managed-account performance is inferred from signal outcomes.

## 7. Synthetic validation

`tests/signals/signal-best-outcome-resolver.test.mjs` covers:
- interleaved events grouped by independent signal ID;
- highest RR selection independent of event order;
- later stop-loss observation not downgrading RR1/RR4;
- interim favorable excursion not becoming a final outcome;
- verified loss when no RR milestone exists;
- conflicting or unverified evidence fail-closed.

`tests/signals/signal-publication-filter.test.mjs` covers:
- VIP-all and daily-report-all retention;
- TP1-or-higher public selection and exclusion of risk-free and stop-loss results;
- RR1–RR4 preservation;
- no stop-loss replacement after RR achievement;
- fail-closed unverified/ambiguous outcomes;
- evidence, pip convention, numeric, and RR-level validation;
- rejection of a loss outcome that conflicts with a recorded RR achievement.
