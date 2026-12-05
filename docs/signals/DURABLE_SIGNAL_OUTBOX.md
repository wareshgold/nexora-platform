# Durable Signal Outbox — D1 Reservation and Delivery State

**Status:** Isolated engineering implementation and synthetic tests only.
**Not deployed:** This migration must not be applied to the active Worker or any production/shared D1 database.

## Design

The existing repository already has a D1 security repository and three isolated security migrations. This signal outbox is a separate domain and does not reuse `scheduled_notices` or `notice_deliveries`, which model generic notices rather than immutable trading signals.

Migration `0004_signal_publication_outbox.sql` creates:

- `signal_publication_events`: immutable source tuple and canonical structured payload, unique on source system + source version + source event ID.
- `signal_publication_deliveries`: one record per exact allowlisted destination, unique on both idempotency key and signal + destination.

Only the four configured destination keys are accepted: `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, `VIP_EN`. No Telegram chat IDs or credentials are stored in the migration.

## Atomic reservation

`D1SignalOutboxRepository.reserveSignal` uses one D1 batch for:
1. inserting the immutable signal event if absent;
2. inserting each destination reservation from the event row only if the stored payload hash matches.

The database unique constraints arbitrate duplicate reservations. Repeating the same source tuple and payload returns the existing records without resetting delivery state. Reusing the same source tuple with changed payload is rejected.

This is a durable reservation primitive, not a publisher. It does not call Telegram.

## Delivery states

- `RESERVED`: durable row exists, not yet claimed.
- `SENDING`: worker holds a lease; an external send may be in progress.
- `SENT`: Telegram success response and message ID were recorded.
- `FAILED_RETRYABLE`: a definite non-acceptance failure permits a delayed retry with the same key.
- `FAILED_TERMINAL`: a definite non-retryable failure.
- `UNKNOWN`: acceptance may have occurred but cannot be proven.
- `QUARANTINED`: unknown outcome requires manual reconciliation.

Expired `SENDING` leases transition to `UNKNOWN`, never back to `RESERVED`. Unknown outcomes cannot be claimed for automatic retry. This deliberately sacrifices automatic recovery to avoid blind duplicate customer messages.

Telegram Bot API sendMessage has no application idempotency token. Exactly-once delivery across the network/crash boundary is therefore not guaranteed.

## Test method

The Node test uses the built-in `node:sqlite` in-memory SQLite engine to execute the exact migration and exercise the repository through a D1-compatible test adapter. It does not connect to Cloudflare, a D1 database, Telegram, MT5, or the active Worker.

Run locally:

```powershell
node --test tests/signals/d1-signal-outbox-repository.test.mjs
```

## Remaining release gates

- Confirm a stable immutable source event ID from the source Runner; do not assume the current symbol/time/direction composite is canonical.
- Verify D1 batch and migration behavior in an isolated Cloudflare test database.
- Add a durable dispatcher with bounded concurrency, leases, and operational reconciliation.
- Implement Persian/English rendering from one immutable payload and verify exact numeric parity.
- Add audit and kill-switch behavior.
- Obtain explicit authorization before production routing or any migration to production D1.
