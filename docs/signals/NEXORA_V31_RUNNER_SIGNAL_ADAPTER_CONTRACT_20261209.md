# NEXORA V3.1 Runner Signal Adapter — Research Contract

**Status:** isolated source-projection implementation; no Worker route, D1 write, Telegram delivery, Runner modification, or deployment.  
**Branch:** `research/v31-runner-signal-adapter-20261209`  
**Scope:** XAUUSD V3.1 Runner event export to a NEXORA signal-candidate projection.

## 1. Purpose

Start the Runner-to-NEXORA signal connection at the source-event boundary. The adapter consumes an exported Runner JSONL stream or parsed event array and projects only a signal candidate whose broker order submission is explicitly reported successful.

It does not decide whether the strategy is correct or profitable. It does not change how the Runner detects or executes trades.

## 2. Inspected Runner source contract

The inspected V3.1 Runner source emits:

- `CANDIDATE`: `signal_id`, `symbol`, and the nested candidate containing `direction`, `trigger_time`, `theoretical_entry`, `sl`, `tp`, `risk`, and `volume`. The event also carries `execution_semantics`.
- `ORDER_RESULT`: the same `signal_id`, `symbol`, `success`, `demo_only`, `tracked_order`, and the gateway `result`.
- `TELEGRAM_SIGNAL`: the Runner's own notification result, which is not treated as evidence that a NEXORA channel received a message.
- `TELEGRAM_DEAL_LIFECYCLE`: a broker-deal observation with explicit signal/order/position/deal identifiers, but not by itself a verified RR or final strategy outcome.

Source references reviewed:
- `wareshgold/xauusd-strategy-a/scripts/run_sp2l_v3_1_xauusd_forward_test.py`
- `wareshgold/xauusd-strategy-a/scripts/run_sp2l_author_replica_multi_symbol_forward_test.py`
- Runner commit `daa5875acc742585ad0fef1824d85e533bad109d`

The Runner's current signal ID is preserved exactly from its `signal_id` field. This adapter does not generate or rewrite it.

## 3. Projection rule

One record becomes `ORDER_ACCEPTED_SIGNAL_CANDIDATE` only when:

1. Exactly one `CANDIDATE` exists for that exact `signal_id`.
2. Candidate and envelope signal IDs match.
3. Candidate symbol and event symbol match and identify XAUUSD (including broker suffix).
4. Direction, trigger time, theoretical Entry/SL/TP, risk, and volume are finite/valid source values.
5. `execution_semantics` is exactly `PENDING_LIMIT_RESEARCH`.
6. Exactly one `ORDER_RESULT` exists for the same signal ID and symbol.
7. The order result reports `success=true`, `demo_only=true`, `result.ok=true`, and a positive `tracked_order` ticket.
8. If `result.order` is present, it exactly matches `tracked_order`.

A candidate without an order result remains `AWAITING_ORDER_RESULT`. A rejected order remains `ORDER_NOT_ACCEPTED`. Missing, duplicated, malformed, mismatched, or unsupported source evidence is quarantined.

## 4. Pending is not filled

The inspected Runner uses `PENDING_LIMIT_RESEARCH`. A successful `ORDER_RESULT` confirms the Runner's successful order submission and ticket, not a broker fill.

Therefore the projection labels the signal `ENTRY_PENDING`. It does not claim that the order has filled, that a position exists, or that a trade outcome is known. A later explicit broker lifecycle event must be handled separately.

## 5. Explicit non-goals

This adapter:
- does not connect to MT5 or read local files by itself;
- does not alter Runner code, event logging, Telegram behavior, or trading;
- does not infer fills from order tickets;
- does not infer RR milestones, stop-loss outcomes, pips, or P/L;
- does not calculate or normalize price levels;
- does not render Persian/English channel messages;
- does not create D1 signal/outbox rows;
- does not authorize publication or invoke the Telegram delivery adapter;
- does not generate BUY/SELL decisions.

Every projected item explicitly carries `publicationAuthorized=false` and `publishNotification=false`.

## 6. Validation

Synthetic tests cover:
- valid CANDIDATE + successful Demo ORDER_RESULT;
- out-of-order source records;
- candidate without order result;
- rejected order;
- conflicting order tickets;
- duplicate candidate events;
- foreign symbol and unsupported execution semantics;
- malformed JSONL;
- deterministic signal ordering.

These tests validate the adapter contract only. They are not evidence of live ingestion, delivery, source completeness, or trading performance.\n\nA read-only local CLI is provided at `scripts/signals/preview_v31_runner_signal_export.mjs`. It accepts an exported Runner JSONL path, reads the file, and prints the projection JSON to stdout. It does not modify the source file or contact any service.

## 7. Next integration stage

After this adapter passes CI, the next isolated stage is a controlled Runner event-export handoff into NEXORA's existing immutable Runner-event evidence store, followed by a preview-only mapping from the stored source evidence into the signal Outbox candidate. No live channel delivery is part of that stage.

A separate owner authorization is required before any production Worker route, D1 migration, Runner export automation, Telegram send, or public/VIP publication is enabled.
