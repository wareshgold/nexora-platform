# V3.1 Lifecycle-to-Signal Link Contract

**Status:** Research/engineering contract; synthetic tests only. No customer-facing lifecycle semantics approved.
**Canonical:** No. All source lifecycle observations retain `canonical: false`.

## Purpose

Attach a raw broker lifecycle observation to one already-existing NEXORA signal only when an upstream adapter can establish exactly one source signal identity. The link gate validates that proposed relationship; it does not independently reconstruct broker correlation.

## Identity boundaries

- `source_observation_id` must be supplied by a source adapter using an independently verified immutable source identity. This contract does not invent an ID formula from timestamps, order tickets, deal tickets, event names, or payload hashes.
- `source_signal_id` must refer to an existing immutable NEXORA signal record.
- The upstream adapter must preserve the evidence used to resolve broker order/position/deal links.
- Exactly one proposed signal ID and exactly one matching stored signal record are required.
- No link is deferred. Multiple proposed IDs, missing target records, duplicate target identities, malformed IDs, unsupported event types, or invalid provenance are quarantined.

## Preservation rules

For an accepted link, retain the exact source event type, source version, observation identity, `canonical: false`, and raw payload. The gate returns the original raw payload reference and does not rewrite or summarize it.

The link is an association only. It does not mutate the original signal, create a new signal, or overwrite original entry/SL/TP values.

## Explicit non-goals

This contract does not define or infer:

- customer-facing `ENTRY PENDING`, `FILLED`, `PARTIALLY FILLED`, `CANCELLED`, `CLOSED`, or outcome statuses;
- fill quantity, remaining quantity, fill aggregation, or average fill price;
- partial-close, full-close, reversal, close-by, or final-result semantics;
- realized P/L from floating position profit;
- timestamp normalization or immutable source event ID construction;
- Telegram publication, retry behavior, or delivery semantics.

The source's `PENDING_ORDER_LIFECYCLE`, `PENDING_ORDER_EXPIRED`, `TELEGRAM_DEAL_LIFECYCLE`, `POSITION_LIFECYCLE`, and `TRAIL_UPDATE` observations remain raw evidence only. Existing unresolved questions in `V31_LIFECYCLE_SOURCE_MAPPING.md` remain unresolved.

## Pure gate contract

`evaluateV31LifecycleSignalLink(observation, existingSignals, proposedLink)` returns one of:

- `LINKED_RAW_OBSERVATION`: exactly one valid existing signal matched;
- `DEFERRED`: no proposed signal link exists;
- `QUARANTINED`: identity, provenance, source type, or uniqueness checks fail.

Every outcome has `lifecycleStatus: null` and `publishNotification: false`. Acceptance does not authorize customer display or Telegram delivery.

## Synthetic coverage

Fixtures cover one exact link, no link, multiple links, missing target, duplicate target identity, missing observation identity, unsupported event type, and incorrect canonical provenance.

No Worker, D1 migration, Telegram channel, Runner, MT5 account, or production routing was changed by this contract.


## 6. Deterministic source-metadata resolution

The V3.1 wrapper currently takes the first metadata record found while iterating a linked-order set. That is not an approved priority rule and can be order-dependent.

The pure helper `resolveV31SignalMetadataLink` now accepts only already-established linked order IDs and the existing signal-order metadata index:
- no linked order IDs or no metadata record: `DEFERRED`;
- exactly one metadata record with a non-empty existing `signal_id`: `LINKED`;
- multiple metadata records (even if they repeat the same signal ID), malformed metadata, duplicate IDs, or invalid input: `QUARANTINED`.

The helper does not query MT5, derive source event IDs, create signals, choose among multiple candidates, normalize lifecycle status, or publish. Its result can be passed to the existing lifecycle-to-signal validation gate. Synthetic tests cover order reversal to prove ambiguous input never selects a first candidate.
