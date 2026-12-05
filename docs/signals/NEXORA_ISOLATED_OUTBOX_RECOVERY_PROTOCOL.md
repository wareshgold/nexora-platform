# NEXORA Isolated Signal Outbox Recovery Protocol

**Status:** Research/design contract only; not production-ready.
**Scope:** NEXORA D1 signal outbox and a future Worker adapter boundary.
**Production impact:** None. This document does not authorize Worker code changes, D1 migration, Telegram calls, Runner changes, or publication.

## 1. Purpose and non-goals

This protocol defines how a future adapter may reserve and deliver one already-approved source event to independently tracked NEXORA destinations while preserving fail-closed recovery.

It does not:
- establish that the current V3.1 Runner is an approved NEXORA source;
- derive an immutable source event ID from a deal ticket, order ticket, timestamp, or current Runner signal key;
- approve source policy, signal content, customer-facing lifecycle wording, fill aggregation, or P/L semantics;
- define Telegram response classification or retryability without a separately reviewed transport contract;
- promise exactly-once Telegram delivery;
- authorize applying migration `0004_signal_publication_outbox.sql` or connecting it to the active Worker.

## 2. Existing isolated repository contract

The inspected implementation consists of:
- `db/migrations/0004_signal_publication_outbox.sql`
- `src/signals/d1-signal-outbox-repository.mjs`
- `src/signals/delivery-idempotency-key.mjs`
- `tests/signals/d1-signal-outbox-repository.test.mjs`

The repository reserves one immutable event and one delivery row per requested destination in a D1 batch. Destinations are allowlisted as `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, and `VIP_EN`. Credentials and Telegram chat IDs are not stored in the migration.

The event uniqueness tuple is exactly:
`(source_system, source_version, source_event_id)`.

The delivery idempotency tuple includes that source tuple and the exact destination key. Repeated reservation returns the existing event/delivery identity without resetting delivery state. A changed payload hash for an existing source tuple is rejected.

**Serialization caveat:** the current payload digest is computed from `JSON.stringify(signal.payload)`. Property insertion order and serialization details therefore affect the digest. Do not silently introduce a different canonical-JSON algorithm; any normalization change requires a versioned contract and migration/replay analysis.

## 3. Required orchestration sequence

A future Worker adapter must keep source admission, reservation, delivery, and reconciliation separate:

1. **Validate source admission.** Require a separately approved source policy and a complete structured source event. Missing or ambiguous source identity is a hard stop.
2. **Reserve atomically.** Call `reserveSignal` once with the approved immutable source tuple, immutable payload, and explicit destination set. A reservation is not a send authorization and is not evidence of delivery.
3. **Process destinations independently.** A failure or ambiguity for one destination must not rewrite another destination's state.
4. **Claim before external I/O.** Call `claimDelivery`; only the worker holding the returned lease token may attempt that destination's Telegram call.
5. **Perform one external attempt.** Do not call Telegram without a successfully persisted claim. Never infer delivery from an HTTP request being initiated.
6. **Persist the observed outcome.**
   - Confirmed successful Telegram response with a valid message ID: `markSent`.
   - Separately proven definite rejection: `markFailed`, with retryable=true only if a reviewed Telegram transport policy permits retry.
   - Timeout, connection reset, lost response, process termination during the call, malformed response, or any outcome where acceptance cannot be ruled out: `markUnknown`.
7. **Recover conservatively.** Expired `SENDING` leases become `UNKNOWN`; they are not reclaimed for automatic resend. `UNKNOWN` requires independent reconciliation and must not be changed back to a sendable state by a generic retry loop.
8. **Reconcile local persistence independently.** A known Telegram success must be recorded/reconciled as `SENT`; journal or analytics repair must never itself trigger another Telegram send.

The adapter must not treat a generic exception, missing response, or boolean `false` as proof of definite non-acceptance.

## 4. State transition contract

| Current state | Evidence / operation | Next state | Automatic send permitted? |
|---|---|---|---|
| No row | Successful atomic reservation | `RESERVED` | Yes, after a successful claim |
| `RESERVED` | Successful `claimDelivery` | `SENDING` | One attempt under the lease |
| `FAILED_RETRYABLE` | Retry time reached and successful claim | `SENDING` | One attempt under the new lease |
| `SENDING` | Confirmed success + matching lease token | `SENT` | No |
| `SENDING` | Proven definite failure + matching lease token | `FAILED_RETRYABLE` or `FAILED_TERMINAL` | Only if retryable and retry time reached |
| `SENDING` | Ambiguous outcome + matching lease token | `UNKNOWN` | No |
| `SENDING` | Lease expires before outcome is durably resolved | `UNKNOWN` | No |
| `UNKNOWN` | Reconciliation determines unresolved ambiguity | `UNKNOWN` | No |
| `UNKNOWN` | Explicit quarantine decision | `QUARANTINED` | No |
| `SENT` | Journal/state repair | `SENT` | No |
| `FAILED_TERMINAL` / `QUARANTINED` | Ordinary retry request | unchanged | No |

The current repository implements the principal transitions above. A production adapter still needs a reviewed policy for interpreting Telegram responses and for handling late responses that race with lease expiry.

## 5. Crash and concurrency boundaries

| Boundary | Durable state expected | Recovery rule |
|---|---|---|
| Before reservation batch commits | No guaranteed event or delivery rows | Revalidate source and reserve again using the same approved immutable identity |
| After reservation, before claim | `RESERVED` | A worker may claim |
| After claim, before Telegram call | `SENDING` with lease | If the lease expires without a durable outcome, transition to `UNKNOWN`; do not assume the call did not happen |
| During Telegram call / response lost | `SENDING` until outcome or lease recovery | `UNKNOWN`; no automatic resend |
| Telegram accepted, before `markSent` commits | Potentially `SENDING` | Acceptance may be ambiguous after process loss; reconcile, do not resend |
| `markSent` committed, later journal failure | `SENT` | Repair journal/analytics only |
| Lease expiry races with a late success response | One conditional state update wins | If lease recovery has already changed the row to `UNKNOWN`, do not force a new send; reconcile the observed message ID through an explicit recovery path |

D1 conditional updates and lease tokens prevent two ordinary workers from simultaneously claiming the same sendable row. They do not make the external Telegram call and the D1 state update one atomic transaction.

## 6. Important implementation review points before any Worker integration

These are integration gates, not claims that the current isolated repository is defective:

1. **Telegram response classifier:** define, source, and test which concrete API responses prove acceptance, prove rejection, or remain ambiguous. Do not map all non-2xx responses or thrown errors to retryable failure.
2. **Late success after lease expiry:** define a narrowly scoped reconciliation operation that can record independently evidenced Telegram acceptance after a row has become `UNKNOWN`, without reopening it for sending. It must not permit arbitrary state overwrite.
3. **Expiry scheduling:** ensure lease-expiry processing is reliably invoked. A lease is not self-expiring in the database; the repository exposes `expireSendingLeasesToUnknown()` and orchestration must call it.
4. **Payload immutability:** preserve the current exact serialization contract or introduce a separately versioned canonicalization contract.
5. **Source identity:** obtain an owner-approved immutable source event ID and namespace. Current V3.1 deal ticket and composite signal key have not been approved as globally unique source event identities.
6. **Destination configuration:** resolve symbolic destination keys to configured chat IDs at send time, with strict allowlisting and no credentials in payloads or logs.
7. **Observability:** log delivery row ID, idempotency key (or a safe derivative), attempt number, state transition, and error class without logging bot tokens, webhook secrets, or private message contents.
8. **Retention and operations:** define retention, manual reconciliation authorization, operator audit trail, and handling for permanently unknown rows before production use.
9. **Concurrency/fault tests:** add adapter-level tests for duplicate triggers, two workers racing, lease expiry racing with a late success, partial destination success, and process loss at every external/durable boundary.

## 7. Source and publication gates remain separate

The existing V3.1 pending-order publication gate requires an explicit `sourcePolicyApproved` input and verified non-dry-run broker order registration before it returns `ENTRY_PENDING`. That pure gate is not an approved source adapter and does not provide an immutable source event ID.

The current lifecycle mapping and delivery-boundary audit also leave source identity, multiple-metadata conflict handling, lifecycle normalization, partial-fill semantics, and customer-facing status wording unresolved. The outbox must not be used to conceal or bypass those gaps.

## 8. Validation evidence and limits

The isolated D1 repository tests exercise reservation idempotency, independent destinations, payload conflict rejection, lease ownership, definite retry behavior, attempt exhaustion, ambiguous outcomes, and expiry-to-`UNKNOWN`. The current local test report for the broader signal test set is 72 passed, 0 failed.

That result validates the tested code paths under synthetic/local SQLite fixtures. It does not validate Cloudflare D1 production behavior, Worker scheduling, Telegram delivery, source event correctness, or production readiness.

## 9. Explicit non-authorization

This protocol does not authorize:
- applying migration `0004_signal_publication_outbox.sql` to any active/shared D1 database;
- changing or deploying the production `nexora-assistant` Worker;
- connecting the SP2L Runner to NEXORA;
- sending Telegram messages or publishing trading signals;
- merging the draft PR;
- changing canonical trading rules or live execution.


## 10. Synthetic concurrency and partial-destination tests

Companion test: `tests/signals/d1-signal-outbox-concurrency.test.mjs`.

The test uses two independent repository instances sharing one in-memory SQLite-backed D1 test adapter. It covers:

1. Concurrent reservation of the same immutable source event converges on one event row and four destination rows.
2. Two workers racing to claim the same destination produce one lease winner.
3. A lease that expires to `UNKNOWN` cannot be changed to `SENT` through the ordinary `markSent` path using the stale lease token; it remains non-sendable.
4. A mixed result across four destinations remains isolated: one `SENT`, one `FAILED_RETRYABLE`, one `UNKNOWN`, and one untouched `RESERVED`.

**Important limitation:** the two-worker test validates the conditional SQL behavior through the local SQLite adapter. It is not a distributed Cloudflare D1 concurrency test and does not prove production scheduling or isolation characteristics.

**Late-success gap remains open:** the current repository intentionally rejects a stale `markSent` after lease expiry, but it has no separate audited reconciliation operation to record independently verified Telegram acceptance against an `UNKNOWN` row. Do not work around this by reopening the row, replacing the lease token, or retrying the send. A future reconciliation API should be separately designed with durable evidence and an atomic audit record before implementation.


## 11. Late-success attempt-ledger design

The follow-on design proposal is `docs/signals/NEXORA_LATE_SUCCESS_ATTEMPT_LEDGER_DESIGN.md`.

It records why the current repository cannot safely reconcile a late success after lease expiry: the expiry transition clears the active lease token and no immutable per-attempt identity/evidence is retained. The proposal describes an append-oriented attempt ledger, atomic claim/attempt creation, conditional late-success reconciliation, conflict handling, and required synthetic tests.

This is design only. The current safe behavior remains `UNKNOWN`; no migration or repository implementation has been changed.


## 12. Official Telegram send-response evidence contract

The reviewed official Bot API response contract is recorded in `docs/signals/NEXORA_TELEGRAM_SEND_RESPONSE_EVIDENCE_CONTRACT.md`.

For ordinary immediate channel publication, the accepted response must contain a complete `ok=true` envelope and a `Message` result with a positive `message_id`, exact configured `chat.id`, expected `chat.type`, and positive `date`, all bound by the adapter to the exact in-flight attempt. The optional `from` field is not required for channel messages.

Telegram documents `message_id` as unique only inside its chat. Collision checks must use `(chat.id, message_id)`. The Bot API does not echo the application's attempt ID, so a response cannot independently prove which local attempt produced it.

A complete `ok=false` envelope is a definite API rejection only when received intact from the configured HTTPS endpoint without protocol contradiction; retryability remains a separate policy. A valid `parameters.retry_after` is a documented flood-control delay. Timeouts, lost/truncated responses, malformed envelopes, and protocol contradictions remain ambiguous and must not auto-retry.

No implementation or production integration is authorized by this source review.
