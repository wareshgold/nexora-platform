# Atomic Gold Report Publication and Supersession Contract

Date: 2026-12-08  
Status: SYNTHETIC / ISOLATED D1 ONLY — NOT APPROVED FOR SHARED OR PRODUCTION DATABASES

## Atomic boundary

The only operation that may change report publication projections is one D1 `batch()` containing:
1. immutable normalized Telegram publication receipt insertion;
2. append-only `REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION` event insertion.

SQLite/D1 triggers validate the receipt-to-candidate binding, exact prior/replacement report digests and lineage, prior report state (`CURRENT_AT_PUBLICATION + UNDER_REVIEW`), candidate state (`UNPUBLISHED_CANDIDATE`), and current event-chain head. The event's AFTER INSERT trigger transitions prior to `SUPERSEDED` and replacement to `CURRENT_AT_PUBLICATION`. A trigger blocks direct status changes without the matching event.

D1 `batch()` is the transaction boundary: any statement or trigger failure aborts the batch, so receipt insertion cannot survive a failed supersession event. The migration is additive and isolated; it does not touch the active Worker or any remote/shared database.

## Concurrency and idempotency

- Event IDs, receipt IDs, candidate IDs, authorization IDs, Telegram message identity, and replacement report IDs have unique constraints.
- Event sequence and previous digest are checked against the database's current head in a BEFORE INSERT trigger. Concurrent stale-head writers fail rather than fork the chain; caller must retry after re-reading the head.
- A retry with the same event ID, receipt ID and publication digest returns `ALREADY_COMMITTED_IDEMPOTENT_REPLAY`.
- Reuse of an event ID for a different receipt/publication is rejected.
- Conflicting candidate, Telegram message, authorization, or receipt identity fails unique constraints and rolls back the batch.
- Append-only triggers reject receipt/event update and delete.

## Preconditions and postconditions

The repository accepts only an already validated publication confirmation and separately supplied receipt data. It does not send Telegram messages or claim a receipt is true. Before transaction, it validates report lineage. Database triggers independently re-check the persisted report state and lineage under the transaction.

Success requires the event row to exist and both status projections to show the expected state. A postcondition mismatch throws; the operation must not be interpreted as successful.

## Limits

This repository does not create report state records, attest source completeness, calculate report values, render messages, authorize a publication, call Telegram, or select production D1. The revision records must be inserted by a separately reviewed workflow. The migration is synthetic-first and must not be applied to a shared/production database without explicit approval. Local SQLite tests and isolated CI D1 migration tests are not production readiness.

## Crash recovery fault model

Synthetic SQLite-backed repository tests inject process-failure outcomes at three boundaries:

1. **Before batch dispatch:** no statement has run; retry performs the normal atomic commit.
2. **After the receipt statement starts but before the event statement completes:** the local transaction is rolled back; neither receipt nor event survives, and prior/replacement projections remain unchanged. Retry commits once.
3. **After the database batch commits but before the caller receives acknowledgement:** both receipt and event already exist and both projections have transitioned. An exact retry is recognized by event ID plus the complete immutable receipt evidence and returns `ALREADY_COMMITTED_IDEMPOTENT_REPLAY`; no second event or receipt is created.

The tests use an in-memory SQLite transaction adapter to exercise rollback and lost-ack behavior deterministically. They do not simulate a real Cloudflare Worker process kill, network partition, D1 regional failover, or platform durability guarantees. Those require a separately approved isolated staging exercise. A timeout or lost acknowledgement must be treated as an unknown outcome and resolved by retrying the exact same event/receipt identity, never by inventing a new publication attempt or Telegram send.

## Cloudflare Workers D1 batch integration test

The CI workflow now starts a dedicated local-only Wrangler Worker bound to the same isolated D1 database used by the migration smoke tests. The harness uses the actual Workers D1 binding `DB.batch([...])` API, not the Node SQLite adapter.

The harness seeds a synthetic prior report and candidate, then submits a two-statement batch:
1. insert a publication receipt;
2. insert a supersession event whose prior-report digest deliberately conflicts with the seeded prior report.

The database trigger must reject statement 2. The Worker then reads the database and requires all four postconditions: zero receipt rows, zero event rows, prior report still `CURRENT_AT_PUBLICATION`, and candidate still `UNPUBLISHED_CANDIDATE`. A successful HTTP 200 response with `state=PASS` is required by CI.

This verifies rollback behavior through the local Workers D1 binding implementation. It is not a remote Cloudflare D1 test and does not establish production durability, regional failover, or real process/network interruption guarantees. No remote database, Telegram destination, or production Worker is accessed.
