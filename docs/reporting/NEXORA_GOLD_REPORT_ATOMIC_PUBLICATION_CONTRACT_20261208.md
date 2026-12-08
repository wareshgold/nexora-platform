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
