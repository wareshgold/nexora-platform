# NEXORA bilingual gold view-model contract

**Status:** Synthetic contract verification; presentation-only.
**Parent:** `feature/english-gold-renderer-parity-20261208`.
**Scope:** One supplied input model consumed by the Persian and English XAUUSD renderers.

## Contract

The two locale renderers consume the same field names and source values for each message family:

- Initial signal: `signalId`, `direction`, `entry`, `stopLoss`, `rr1`–`rr4`, optional `publishedAtTehran`.
- Lifecycle update: `signalId`, `direction`, `eventType`, `resultPips`, optional `exitPrice` and `eventTimeTehran`.
- Daily/weekly reports: `periodLabel`, `closedPositions`, and the same optional metric strings.
- VIP rows and weekly daily-breakdown rows are supplied upstream and are rendered only from those supplied values.

## Invariants tested

- The exact same immutable synthetic object is passed to both locale renderers.
- Source-provided price, result, identity, metric, time, and row strings remain visible in both outputs without locale-specific recalculation.
- Both outputs use HTML parse mode and enforce the Telegram 4096-character bound.
- Public reports never expose individual VIP rows.
- Missing required inputs fail closed in both locales.
- Dynamic note text is escaped in both locales.

## Explicit non-claims

These tests do not establish that any source data is complete, reconciled, correctly timestamped, or approved for customer reporting. They do not validate pip units, P/L calculations, lifecycle classification, RR touch/fill semantics, channel permissions, delivery, or publication readiness. No MT5, Worker, D1, Outbox, Telegram, or Runner integration is performed.

Run:

```bash
node --test tests/reporting/bilingual-gold-view-model-contract.test.mjs
```

## Locale-neutral presentation facade

`src/reporting/gold-message-renderer.mjs` exposes one deterministic dispatcher for the six message families and two supported locales (`fa`, `en`). It accepts an explicit `messageType` and an already prepared `viewModel`, then delegates to the selected pure renderer. Unknown locales, message types, and malformed view models fail closed.

The facade does not select a Telegram destination, perform publication authorization, calculate metrics, create Outbox records, or send messages.

Focused test:

```bash
node --test tests/reporting/gold-message-renderer.test.mjs
```
