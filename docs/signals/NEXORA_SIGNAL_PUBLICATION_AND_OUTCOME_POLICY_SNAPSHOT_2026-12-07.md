# NEXORA Signal Publication and Outcome Policy — Decision Snapshot

Date: 2026-12-07
Status: PROVISIONAL OWNER DECISION — SUBJECT TO REVISION
Scope: Product/publication policy only. This snapshot does not define trading logic, RR measurement, execution behavior, or production authorization.

## 1. Channel publication policy

### VIP destinations
- VIP Persian and VIP English are intended to receive the complete authorized live-signal stream.
- VIP destinations may receive signal lifecycle and outcome updates, subject to separately approved message templates and source evidence.

### Public destinations
- Public Persian and Public English may receive a selected subset of live signals.
- Public channels may also publish performance and outcome reporting to demonstrate transparency and service quality.
- Public reporting must not conceal losses, selectively present only winners, or imply that a selected live-signal subset represents the entire VIP signal universe.
- Any selected sample or cohort must be identified as such. Aggregate reporting must state its scope, period, and denominator.

### Language parity
- Persian and English renderings must preserve identical source trading values and signal identity. Localized wording may differ.
- Public-versus-VIP selection is a distribution policy, not permission to alter the underlying signal record or its trading values.

## 2. Separate market outcome from account execution

- Signal-level RR milestones/outcome describe verified market movement relative to the original signal contract, once that contract is approved.
- Connected-account execution outcome describes what actually happened on a particular account, including fill, broker constraints, trailing, stop movement, and realized P/L.
- These are separate records and must not overwrite or be represented as one another.
- A market RR milestone may be reached even if an account was already exited by its own trailing/stop logic; any report must label which outcome it describes.

## 3. RR publication preference — provisional

- VIP reporting is intended to include RR milestone updates and a final outcome, subject to message-volume/template review.
- Public reporting may include selected signal examples and transparent aggregate results; it must not be used to misrepresent the complete service record.
- Exact cadence, delay, selection criteria, and compactness remain OPEN.

## 4. Explicitly unresolved — do not invent

No canonical RR outcome engine or RR1–RR4 calculation is approved by this snapshot. The following remain unresolved until source contracts and market-data evidence are reviewed:
- RR anchor: original signal entry/initial SL versus any other source-defined anchor.
- Price source and side used to establish a touch.
- Tick-level versus OHLC/candle confirmation.
- Intrabar ordering when a target and stop could both be touched.
- Spread, gaps, missing/stale data, and session boundaries.
- Signal expiry, cancellation, invalidation, and post-expiry movement.
- Whether milestone publication is immediate, delayed, batched, or final-only.
- Relationship between source signal events, RR milestones, and final market outcome.

No formula, tolerance, fill semantics, or execution rule may be inferred from this policy snapshot.

## 5. Authority and change control

- This is a provisional business/product decision snapshot, not a frozen technical contract.
- The owner may revise it. A later decision must supersede this snapshot explicitly and preserve the historical record.
- Implementation requires a separate source-aligned technical contract, tests/fixtures, and explicit authorization.
- This snapshot does not authorize Telegram sends, Cloudflare/D1 access, migrations, production deployment, or MT5/Runner changes.
