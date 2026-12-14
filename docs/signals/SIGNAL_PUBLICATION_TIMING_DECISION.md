# NEXORA Signal Publication Timing Decision

**Decision date:** 2026-12-05  
**Decision owner:** User  
**Status:** Business timing selected; source-semantic verification remains a release gate.

## Approved timing

NEXORA VIP publication should be triggered at the first successful source execution result for a generated candidate, rather than waiting for a later broker-confirmed fill event.

The initial customer-facing lifecycle state is **ENTRY PENDING**. It must not be described as filled, opened, or executed merely because the source runner returned a successful order-submission result.

## Required event sequence

1. Source emits a structured candidate.
2. Runner attempts order submission.
3. Runner returns a successful order result.
4. Publisher validates the source event and required structured fields.
5. Publisher creates one immutable signal record and routes equivalent Persian and English renderings to the configured VIP destinations.
6. Subsequent broker-observed order/deal/position events update the existing signal lifecycle; they must not create a second signal.

## Source truth and unresolved technical gate

The current inspected V3.1 runner calls its signal-notification path only after `ORDER_RESULT.success` is true. Its configured order mode is `PENDING_LIMIT_RESEARCH`. This establishes the current code path, but it does not by itself prove the exact broker acknowledgement semantics or which result fields reliably identify a placed pending order.

Before enabling publication, engineering must inspect and fixture the exact gateway result contract and prove:
- what `success=true` means (request accepted, order placed, or another state);
- which broker ticket/order identifier is returned and when;
- whether the returned order is still pending, already filled, rejected, or partially filled;
- that a timeout/ambiguous response cannot produce a duplicate customer signal;
- that a retry reuses the same stable signal identity.

Until this is proven, the event may be prepared in staging but must not be routed to customers.

## Customer-facing rules

- The initial lifecycle label is **ENTRY PENDING** only when source evidence confirms a pending order.
- If the gateway confirms order placement but does not establish pending status, the publisher must use a separately approved neutral state; it must not guess.
- A fill is reported only after broker-observed fill evidence.
- A failed or ambiguous order result must not produce a customer signal.
- BUY/SELL direction, entry, stop loss, take profit, symbol, and signal identity come from structured source fields. No AI inference or translation may alter numeric values.
- Persian and English messages are two renderings of one immutable signal record.
- No performance claim, guarantee, or live-execution claim is inferred from this timing decision.

## Explicit non-goals

This decision does not:
- declare the current Demo/Research runner a production-approved live source;
- approve canonical Strategy A geometry or execution rules;
- approve the existing Telegram formatter (including its TP label inconsistency);
- enable a production publisher, change the Runner, change MT5, or send customer signals;
- merge or deploy any code.

## Next gate

Build synthetic fixtures for successful placement, failure, ambiguous timeout, duplicate result, pending-to-filled transition, partial/multiple deals, cancellation/expiry, and Persian/English value parity. First verify the exact gateway result contract against source code. Only then implement a deterministic publisher adapter.
