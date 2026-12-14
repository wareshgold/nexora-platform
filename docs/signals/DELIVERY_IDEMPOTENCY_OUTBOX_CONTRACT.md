# NEXORA Delivery Idempotency and Outbox Reservation Contract

**Status:** Proposed engineering contract; not connected to production storage or Telegram.
**Scope:** One logical source signal delivered independently to four allowlisted destinations.

## 1. Identity

A delivery identity is derived from the exact tuple:

- source system;
- source version;
- immutable source-originated event ID;
- exact destination identity.

The language label alone is not a destination identity. Persian public, Persian VIP, English public, and English VIP are four distinct destination keys. The exact Telegram chat identifiers remain configuration and are not hard-coded into this helper.

The helper `createSignalDeliveryIdempotencyKey` computes a versioned SHA-256 key from a canonical JSON tuple. Retries with the same tuple produce the same key. A different event, source identity/version, or destination produces a different key.

The current Runner's composite `symbol:trigger_time:direction` must not be silently adopted as the immutable event ID. Its uniqueness, timestamp normalization, and lifecycle identity semantics still require source confirmation.

## 2. Reservation must be atomic

Hashing is not duplicate prevention by itself. Before any Telegram request, a future durable store must atomically insert a delivery reservation with a unique constraint on `idempotency_key`.

A conceptual delivery record should include:
- idempotency key (unique);
- source event ID and immutable source provenance;
- exact destination key;
- payload hash and rendered-message hash;
- state: `RESERVED`, `SENDING`, `SENT`, `FAILED_RETRYABLE`, `UNKNOWN`, or `QUARANTINED`;
- attempt count and timestamps;
- Telegram message ID when a response is confirmed;
- last error category, without secrets.

The unique constraint, not a read-then-write check, must arbitrate concurrent workers. A second reservation for the same key must return the existing record and must not create another send job.

## 3. Delivery state transitions

- `RESERVED -> SENDING`: worker claims the reservation using an atomic compare-and-set / lease.
- `SENDING -> SENT`: Telegram success response is received and message ID is durably recorded.
- `SENDING -> FAILED_RETRYABLE`: a definite failure establishes that Telegram did not accept the message and retry policy permits another attempt.
- `SENDING -> UNKNOWN`: request outcome is ambiguous, including timeout or process crash after Telegram may have accepted it.
- `UNKNOWN -> SENT`: reconciliation finds evidence that Telegram accepted the original request.
- `UNKNOWN -> QUARANTINED`: acceptance cannot be established safely; do not blindly resend.
- `FAILED_RETRYABLE -> SENDING`: a controlled retry reuses the same idempotency key and reservation.

Telegram Bot API sendMessage does not provide an application idempotency key. Therefore, exactly-once delivery cannot be guaranteed across the network/crash boundary. The system must state this limitation and use durable state, reconciliation, and a conservative policy for ambiguous outcomes.

## 4. Four-destination behavior

One source event creates four independent destination delivery records only after source validation and publication authorization. A failure for one destination must not create a new logical signal or resend to destinations already confirmed as SENT.

Persian and English content must be rendered from the same immutable structured signal record. Before reservation, assert exact parity of direction, entry, SL, TP, symbol, and signal identity. Localized labels may differ; machine values may not.

## 5. Synthetic tests

The fixture set covers:
- retry of the same event to the same destination;
- same event across four destinations;
- distinct events to one destination;
- Telegram accepted then local crash;
- concurrent duplicate reservations;
- missing source event ID.

The pure key helper and unit tests do not implement database reservation, worker leases, Telegram delivery, or crash reconciliation. Those require a separately selected and reviewed durable store and explicit operational approval.

## 6. Release gates

Do not enable routing until:
- source event ID is source-confirmed and immutable;
- destination identifiers are approved and configured;
- a durable store with atomic uniqueness and state transitions is selected;
- concurrency, crash, and reconciliation tests pass;
- payload immutability and bilingual numeric parity tests pass;
- rollback and kill switch are documented;
- production publishing is separately authorized.
