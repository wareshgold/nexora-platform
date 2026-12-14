# NEXORA Synthetic Publication Preview — Seven-Day Observation Protocol

Status: research-only; no production activation.

## Purpose

Provide a deterministic review projection before any source integration or publication. This preview is explicitly synthetic. It is not a feed from MT5, Runner, D1, or Telegram and must never be presented as observed trading performance.

## Preview contract

- Input events must carry `dataClass: "SYNTHETIC"`; any other classification is rejected.
- Events are grouped by exact `signalId`; timelines are ordered by UTC timestamp and event ID.
- The best outcome resolver consumes only pre-verified facts. It does not infer RR touches, fills, pip values, or SL/TP geometry.
- The public/VIP filter consumes the resolver output; it does not verify the underlying source.
- No Worker route, D1 write, Telegram adapter, scheduler, or Runner connection is exposed by this preview module.
- Output is labelled `SYNTHETIC` and `PREVIEW_ONLY_NO_DELIVERY`.

## Seven-day review checklist

For each daily review, record:
1. Number of input events and distinct signal IDs.
2. Per-signal timeline and selected best outcome.
3. VIP inclusion and daily-report inclusion.
4. Individual public eligibility and exact policy reason.
5. Ambiguous, unclassified, and quarantined counts.
6. Duplicate, missing, out-of-order, or contradictory synthetic event cases.
7. Any mismatch between expected fixture result and rendered preview.

Do not treat a green test suite as evidence of a live statistical edge or source correctness. Do not connect real Runner events until source event semantics, signal-to-order linkage, fill meaning, RR evidence, and pip convention have each been independently confirmed.

## Exit criteria before source integration

- Seven consecutive daily reviews completed with saved, reproducible outputs.
- No unexplained difference between fixture expectations and preview output.
- All observed defects documented and fixed on a research branch with regression tests.
- Source mapping and pip convention independently attested.
- Explicit owner review of the complete evidence package.

Passing this observation period does not authorize merge, deployment, D1 migration, Telegram delivery, or live trading.
