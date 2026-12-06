# NEXORA Attempt Ledger — Design Closure Decisions and Synthetic Validation Plan

**Status:** Design decisions for review; implementation and migration remain separate gates.  
**Date:** 2026-12-05  
**Branch:** `design/attempt-ledger-closure-20261205`  
**Scope:** Isolated NEXORA signal outbox only.  
**Production impact:** None. No migration, D1 database, Worker, Telegram API, bot credential, Runner, channel, or production state was changed.

This record closes several previously open design questions. It does not claim that a late response can be recovered after process loss, and it does not authorize implementation or deployment.

## 1. Decisions

### D1 — Evidence retention: normalized envelope, bounded and redacted

Persist a bounded normalized response-evidence record, not the raw Telegram response body.

Required retained fields:
- attempt ID, delivery ID, destination key, configured chat ID used for the attempt;
- HTTP status, body-complete flag, response-received timestamp;
- Telegram `ok`, classification, controlled reason code;
- returned chat ID, chat type, positive message ID, positive Telegram date when present;
- SHA-256 of the exact response bytes, when bytes were received;
- payload SHA-256 and a schema/version identifier for the evidence record.

Do not retain bot tokens, request URLs containing credentials, response descriptions, arbitrary Telegram fields, message text, captions, or other payload content. Do not treat the digest as a substitute for the normalized evidence fields. The normalized record is application audit evidence, not a Telegram-signed receipt.

Apply explicit maximum lengths and reject unknown enum values. Retention duration and deletion/archival schedule remain an operational policy decision before any production use; do not invent a duration in code.

### D2 — Evidence provenance and operator identity

The only automatically reconcilable late success is a complete response received by the same still-running invocation that owns the immutable attempt context, with that context bound to the exact attempt and delivery.

The Bot API does not echo the local attempt ID. Therefore:
- A response arriving after lease expiry may be considered only while the original invocation still holds its exact attempt context.
- Persist the response against that attempt and run the conditional reconciliation path.
- If the process has terminated, restarted, or lost its in-memory context before durable response capture, there is no automatic reconstruction or reconciliation.
- No operator-supplied screenshot, copied JSON, log line, message link, or manually entered message ID is accepted as sufficient evidence in this phase.
- Manual reconciliation is deliberately unsupported. If introduced later, it requires a separately approved operator identity provider, role/permission model, evidence verification procedure, dual-control decision for conflicts, and immutable actor audit.

For machine-originated records, actor provenance is the authenticated Worker service identity/configuration version plus invocation correlation metadata. Do not log secrets or assume an unverified human identity.

### D3 — Attempt and message identity

- Generate a cryptographically strong immutable `attempt_id` before the claim operation.
- Keep a unique attempt number per delivery.
- Keep `current_attempt_id` on the delivery row after lease expiry; it is correlation metadata only and never grants send permission.
- Store Telegram message identity as the composite `(telegram_chat_id, telegram_message_id)`.
- One attempt may not silently be associated with two different Telegram message identities. Conflicting claims quarantine; arrival order never chooses a winner.
- `UNKNOWN` and `QUARANTINED` remain non-sendable. Reconciliation never calls Telegram and never returns a delivery to a sendable state.

### D4 — D1 atomicity: use database-enforced invariants, not assumptions about batch results

Cloudflare's official D1 documentation states that `DB.batch([...])` executes statements in order in one SQLite transaction and rolls the entire batch back if a statement fails. It also explicitly warns that an `UPDATE` matching zero rows is still a successful statement and does not roll back the batch.

Consequences for the design:
- Never assume a zero-row conditional update automatically aborts a batch.
- Never perform a separate read/check followed by an unguarded write and call it atomic.
- Claim + attempt creation must be enforced by a single SQL statement with database-side trigger/constraint logic, or another demonstrably atomic pattern where a failed precondition causes a SQL error and rollback. A trigger that inserts the attempt row from the successful guarded delivery transition is the preferred design candidate because both effects belong to the same SQLite statement.
- Reconciliation must similarly couple the exact guarded delivery transition, attempt outcome, and immutable audit insertion so that any violated invariant raises a database error and rolls back all effects.
- A batch may group these statements, but the design must prove how a failed guard causes rollback; checking `meta.changes` only after a batch is too late to undo earlier committed statements.
- Do not use SQL `BEGIN`, `COMMIT`, or savepoints through the D1 Worker binding.
- Do not use `D1Result.meta.changes === 1` as proof that one delivery row changed when triggers are attached. Cloudflare defines `meta.changes` using SQLite `sqlite3_total_changes()`, which includes trigger writes. Use a guarded `UPDATE ... RETURNING id` and inspect the returned row with `.first()` for a single-row transition; for a bulk transition use `.all()` and count returned delivery IDs. A zero-row RETURNING result is the no-claim/no-transition signal.

Additional official reference reviewed 2026-12-06:
- https://developers.cloudflare.com/api/resources/d1/ — `meta.changes` is based on `sqlite3_total_changes()`.
- https://developers.cloudflare.com/d1/best-practices/query-d1/ — conditional atomic update using `UPDATE ... RETURNING ...` and `.first()`.

Official references reviewed 2026-12-05:
- https://developers.cloudflare.com/d1/worker-api/d1-database/ — batch transaction and rollback semantics; zero-row UPDATE caveat.
- https://developers.cloudflare.com/d1/sql-api/sql-statements/ — D1-managed transactions and conditional atomic updates.

This is a documented platform contract, not evidence that the current local SQLite adapter reproduces Cloudflare D1 behavior. Before implementation, add a test against an isolated disposable Cloudflare D1 database after separate authorization.

### D5 — Migration versioning

Do not modify or replace shared migration `0004_signal_publication_outbox.sql`. The attempt ledger requires a new separately numbered migration proposal after the schema and trigger design has been reviewed. The new migration must be additive, include foreign keys and uniqueness constraints, and define explicit rollback/forward-recovery handling. It remains unapplied.

## 2. State and reconciliation invariants

1. A delivery can have at most one current attempt.
2. Each claim that actually transitions a delivery to `SENDING` creates exactly one immutable attempt record in the same database-atomic operation.
3. A failed claim creates no attempt record.
4. Lease expiry changes the delivery to `UNKNOWN`, clears active lease credentials, and preserves attempt identity.
5. A late response is eligible only for the exact current attempt, exact delivery, exact configured destination, exact payload digest, and exact invocation context.
6. A valid late acceptance can change only the matching `UNKNOWN` delivery to `SENT`, while recording the attempt acceptance and immutable audit evidence atomically.
7. If a newer attempt exists, attempt identity differs, destination mapping changed, response evidence conflicts, or the message identity is already claimed elsewhere, quarantine or defer; never overwrite.
8. Duplicate identical reconciliation is idempotent and creates no duplicate audit event.
9. Reconciliation performs no network call and cannot issue or authorize a send.
10. No evidence after process loss means the delivery remains `UNKNOWN`.

## 3. Required normalized evidence shape

The proposed versioned record is intentionally narrow:

| Field | Rule |
|---|---|
| `evidence_schema_version` | Required fixed version string |
| `attempt_id`, `delivery_id` | Exact immutable local IDs |
| `destination_key` | One of the four configured destination keys |
| `configured_chat_id` | Safe integer captured before send |
| `http_status` | Integer 100–599 |
| `body_complete` | Boolean |
| `response_received_at` | Valid UTC timestamp |
| `response_sha256` | 64 lowercase hex characters, nullable only when no complete body bytes were received |
| `telegram_ok` | Boolean or null when no valid envelope exists |
| `telegram_chat_id`, `telegram_chat_type` | Validated response fields or null |
| `telegram_message_id`, `telegram_date` | Positive integers or null |
| `classification` | Controlled enum: ACCEPTED, DEFINITELY_REJECTED, AMBIGUOUS, QUARANTINED |
| `reason_code` | Controlled, non-sensitive enum |
| `payload_sha256` | 64 lowercase hex characters |
| `worker_build_id`, `invocation_id` | Non-secret provenance identifiers |

This record does not store raw body bytes, Telegram descriptions, arbitrary fields, or message content. The classifier output alone is not sufficient evidence unless the adapter persists the associated transport metadata and response digest.

## 4. Synthetic test plan — acceptance matrix

These tests are required before implementation is considered complete. They must use synthetic fixtures and a disposable database only.

| ID | Scenario | Expected invariant |
|---|---|---|
| AL-01 | Successful claim | One delivery transition and exactly one attempt row |
| AL-02 | Claim precondition fails | No attempt row; no lease returned |
| AL-03 | Attempt insert/trigger constraint fails | Delivery claim rolls back |
| AL-04 | Two workers claim concurrently | Exactly one claim/attempt winner |
| AL-05 | Lease expires | Delivery becomes UNKNOWN; attempt ID remains |
| AL-06 | Stale lease calls ordinary markSent | Rejected; UNKNOWN unchanged |
| AL-07 | Exact late success with durable invocation context | Atomic UNKNOWN→SENT + attempt ACCEPTED + one audit row |
| AL-08 | Process loss before durable response capture | UNKNOWN remains; no reconstruction |
| AL-09 | Wrong attempt or delivery ID | No state mutation; quarantine/defer per invariant |
| AL-10 | Wrong destination/chat ID/type | No SENT transition; quarantine |
| AL-11 | Wrong payload digest | No SENT transition; quarantine |
| AL-12 | Newer attempt exists | Old response cannot update current delivery |
| AL-13 | Duplicate identical reconciliation | Idempotent; one audit row |
| AL-14 | Two different message IDs for one attempt | Conflict quarantined; no overwrite |
| AL-15 | Same message ID in different chats | Distinct identities |
| AL-16 | Same chat/message claimed by another delivery | Conflict quarantined |
| AL-17 | Two reconcilers race | Exactly one valid transition; no partial audit |
| AL-18 | Audit insert fails | Attempt and delivery changes roll back |
| AL-19 | Reconciliation path instrumented for network calls | Zero Telegram/network calls |
| AL-20 | Reconciliation output inspected | Never returns RESERVED, SENDING, or retryable state |
| AL-21 | One destination reconciles while another is UNKNOWN | Only exact delivery row changes |
| AL-22 | Invalid/missing actor provenance | Reconciliation rejected |
| AL-23 | Evidence exceeds bounds or includes forbidden fields | Rejected/redacted before persistence |
| AL-24 | D1 batch includes a guarded UPDATE matching zero rows | Test proves no partial writes can commit; a zero-row result alone is not treated as rollback |

## 5. Required validation layers

1. Pure unit tests for evidence normalization, identity matching, and eligibility.
2. SQLite fixture tests for constraints/triggers and deterministic state transitions; label these local/synthetic only.
3. Two independent repository instances racing on a shared test database.
4. Fault injection at every write boundary, including attempt insertion and audit insertion.
5. Disposable Cloudflare D1 integration test for actual D1 batch, trigger, conditional update, and rollback semantics, after explicit authorization.
6. Exact-commit CI with test counts, fixture hashes, and migration hash recorded.

A local SQLite pass cannot close step 5. No Cloudflare D1 test, Worker deployment, or Telegram request has been performed by this design update.

## 6. Explicitly unresolved / not inferred

- Production evidence retention duration and archival/deletion policy.
- Human operator reconciliation and identity provider; unsupported in this phase.
- Actual Cloudflare D1 integration behavior for the proposed trigger/schema; requires isolated authorized test.
- Exact migration DDL and trigger implementation; requires a separate migration review.
- Source event identity and publication eligibility; still blocked by the source-admission workstream.
- Any trading geometry, event/fill semantics, signal generation, or BUY/SELL authority; outside this design.

## 7. Non-authorization

This document does not authorize:
- implementation of the attempt ledger;
- creation or application of a migration;
- D1 database provisioning or modification;
- Worker deployment or Telegram API calls;
- secret provisioning/rotation;
- connection of the trading Runner;
- publication, VIP invitations, payment collection, or production changes.

The safe runtime behavior remains unchanged: expired or ambiguous delivery stays `UNKNOWN`, non-sendable, until a separately reviewed and tested reconciliation implementation exists.
