# NEXORA Signal Publication Contract

**Status:** Proposed transport boundary only; not a canonical SP2L rule set.
**Current state:** No production SP2L-to-NEXORA connection is enabled.
**Audience:** Engineering, operations, and content localization.

## 1. Non-negotiable source boundary

The signal publisher is a delivery adapter, not a strategy engine.

- It must consume an event emitted by an explicitly approved source component.
- It must not scan market prices, reconstruct a pattern, calculate an entry, derive a stop/target, or decide BUY/SELL.
- It must not turn a candidate, pending order, broker deal, or research artifact into a customer signal unless the source contract explicitly defines that mapping.
- It must preserve the source's exact numeric values and source timestamps. No rounding, price conversion, inferred fills, or translated numeric formatting in the machine payload.
- It must reject missing, malformed, stale, duplicated, unsupported, or environment-mismatched events.
- It must never mix Research, Demo, and Real environments.
- AI may localize explanatory text only after the structured event has passed deterministic validation. AI cannot create, amend, or approve signal fields.

No P-Gap, AB=CD, fill, execution, SL/TP, target, or lifecycle semantics are defined by this document.

## 2. Proposed transport envelope (non-canonical)

The following is an integration envelope proposal, not a statement that these fields exist in the current Runner. Every source field mapping must be verified against actual source code and immutable event examples before implementation.

| Field | Purpose | Requirement |
|---|---|---|
| `event_id` | Stable identity of this source event | Required; source-originated and unique |
| `event_type` | Source-defined event category | Required; allowlisted values only |
| `source_system` | Exact emitting component | Required |
| `source_version` | Source build/version identity | Required |
| `source_event_time` | Source timestamp with explicit timezone | Required |
| `environment` | Research / Demo / Real | Required; exact enum |
| `instrument` | Source symbol | Required; allowlisted XAUUSD instrument only in initial scope |
| `payload` | Source-owned event fields | Schema versioned; no inferred values |
| `correlation_id` | Links lifecycle updates to the originating logical signal | Required where source provides it |
| `schema_version` | Transport schema version | Required |

This envelope intentionally does not define the meaning of direction, entry, stop, target, order status, fill, or outcome. Those meanings must be established by the authoritative source and owner-approved publication policy.

## 3. Mapping register — unresolved until evidence is collected

| Concept | Required evidence | Current status |
|---|---|---|
| Signal creation event | Exact producer function and event example | Unresolved |
| Signal identity | Stable source key across updates | Unresolved |
| BUY/SELL meaning | Source definition and direction mapping | Unresolved |
| Entry price and entry semantics | Source field and meaning | Unresolved |
| Stop loss / take profit | Source fields and meaning | Unresolved |
| Pending vs filled | Explicit source lifecycle contract | Unresolved |
| Partial fills / multiple deals | Source-owned aggregation semantics | Unresolved |
| Cancellation / expiry | Explicit source event and reason | Unresolved |
| Outcome / performance | Broker-confirmed or explicitly defined source record | Unresolved |
| Demo vs Real | Immutable environment provenance | Unresolved |
| Persian/English localization | Field-level localization allowlist | Proposed only |

The current durable deal-notification outbox is not, by itself, a signal-publication source. A broker deal lifecycle notification must not be relabelled as a new signal.

## 4. Deterministic validation and delivery

Before any channel send:

1. Authenticate the machine-to-machine sender independently from the Telegram webhook.
2. Validate content type, request size, schema version, event type, source identity, timestamp, environment, and allowlisted instrument.
3. Verify the source event identity and provenance against an approved source registry.
4. Persist the exact source payload and rendered language variants in a durable outbox before external send.
5. Apply an idempotency key derived from the stable source event identity and destination language/channel.
6. Route only through an explicit destination allowlist.
7. Record provider response/message ID, attempt, outcome, and timestamps.
8. On failure, retain the durable item and follow a documented at-least-once recovery policy. Do not claim exactly-once Telegram delivery.
9. Publish lifecycle updates as linked events; never overwrite the original event record.
10. Keep a reconciliation path for events accepted by Telegram before a local crash.

The initial machine-to-machine endpoint must be disabled until authentication, route authorization, idempotency, rate limits, audit, and negative tests are complete.

## 5. Localization contract

Allowed localization:
- Static labels such as Instrument, Direction, Entry, Stop Loss, Take Profit, Status, and Reference.
- Human-readable explanatory notes approved by the source/publisher policy.
- Date/time display format, while preserving the original machine timestamp and timezone.

Not allowed:
- Changing numeric values or decimal precision.
- Converting between broker points, pips, or price units.
- Translating or reinterpreting event status without an approved mapping.
- Inventing confidence, probability, win rate, expected return, or urgency.
- Omitting a risk field present in the source event.
- Producing a Persian and English version with different trade parameters.

## 6. Required synthetic fixtures before implementation

Create synthetic-only fixtures for:
- Valid source event, both language renderings identical in structured values.
- Duplicate event ID and duplicate destination delivery.
- Missing or invalid source provenance.
- Research/Demo/Real environment mismatch.
- Unsupported symbol or event type.
- Missing timezone / malformed timestamp.
- Numeric mutation during localization.
- Telegram acceptance followed by local persistence failure.
- Partial send across the four destinations.
- Lifecycle update referencing an unknown original event.

Fixtures must not contain real account IDs, customer data, credentials, or live trade instructions.

## 7. Release gate

No real VIP signal can be published until:
- The source event and every published field are source-confirmed.
- The owner approves the event-to-signal mapping and routing policy.
- Synthetic fixtures and deterministic tests pass.
- A separate isolated Telegram delivery test passes for both languages.
- Four channel IDs and bot permissions are verified.
- A documented rollback and kill switch exist.
- Production deployment and signal publishing are separately authorized.

Until then, use only clearly labelled non-actionable test notices in an isolated destination.
