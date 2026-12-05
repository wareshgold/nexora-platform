# NEXORA Late Telegram Success Reconciliation — Attempt Ledger Design

**Status:** Design proposal only; not implemented.
**Scope:** Isolated NEXORA D1 signal outbox.
**Production impact:** None. No migration, repository, Worker, Telegram, Runner, or production database changes are authorized by this document.

## 1. Decision

The current repository cannot safely reconcile a late Telegram success after a sending lease has expired.

Observed current behavior:
- `claimDelivery` writes a lease token and expiry to the delivery row.
- `expireSendingLeasesToUnknown` changes the delivery to `UNKNOWN` and clears both lease fields.
- `markSent` requires `status='SENDING'` and the matching current lease token.
- The row retains only the total `attempts` counter; it does not retain an immutable attempt identifier or attempt-level evidence.
- Therefore, after expiry, the repository cannot prove which specific send attempt produced a late response. It correctly rejects the stale `markSent`.

**Safety decision:** keep the row `UNKNOWN`. Do not re-open it, replace a lease token, infer success from a log line, or resend. A late response is a reconciliation candidate, not an automatic state transition.

## 2. Required design: immutable attempt ledger

Before implementation, add a separately reviewed migration proposal with an append-oriented attempt table. Each successful claim must have a durable attempt identity independent of the mutable delivery row.

Proposed logical fields:

| Field | Purpose |
|---|---|
| `attempt_id` | Immutable unique ID created before the claim transaction |
| `delivery_id` | Exact destination delivery row |
| `attempt_number` | Monotonic attempt number for that delivery |
| `lease_token_hash` | Hash of the lease token; never persist the raw token in the attempt ledger |
| `claimed_at` / `lease_expires_at` | Claim interval |
| `attempt_state` | `CLAIMED`, `ACCEPTED`, `DEFINITELY_REJECTED`, `AMBIGUOUS`, or `EXPIRED_UNKNOWN` |
| `telegram_message_id` | Present only after a validated Telegram success response; must be positive for ordinary immediate channel publication |
| `telegram_chat_id` | Observed destination returned by Telegram; compare with the configured destination mapping |
| `telegram_chat_type` / `telegram_message_date` | Observed chat type and positive Telegram message timestamp used by the send-response evidence contract |
| `response_received_at` | Time the adapter received the response |
| `response_sha256` | Digest of the bounded, redacted response evidence; not a substitute for preserving the required audit evidence |
| `evidence_kind` | Controlled enum describing direct API response evidence versus operator-supplied evidence |
| `created_at` / `updated_at` | Audit timestamps |

The table should have a unique constraint on `(delivery_id, attempt_number)`, a unique `attempt_id`, and foreign keys that prevent attempts from outliving their delivery. Telegram message identity must be unique by the composite `(telegram_chat_id, telegram_message_id)`; Telegram documents `message_id` as unique only inside its chat, not globally. Raw bot tokens, webhook secrets, and unnecessary message contents must never be stored.

The delivery row should gain a nullable `current_attempt_id` reference. This field identifies the most recent attempt even after the active lease fields are cleared. It must not be used as a send authorization.

## 3. Atomic claim proposal

A claim must atomically:
1. Conditionally update one sendable delivery row to `SENDING`, increment `attempts`, set lease token/expiry, and set `current_attempt_id`.
2. Insert exactly one attempt-ledger row for the resulting attempt number and delivery ID.
3. Commit both changes in one D1 batch/transaction.
4. Return a lease only if both durable writes are confirmed.

If the conditional delivery update affects zero rows, no attempt row may be inserted. If the attempt insert fails, the whole batch must roll back. The implementation must not return a lease based only on an in-memory generated token.

## 4. Attempt outcomes

The adapter must classify the concrete Telegram result under a separately reviewed transport contract:

- **Validated acceptance:** a successful Telegram API envelope with a valid positive `message_id`, a returned `chat.id` matching the exact configured destination, and response evidence bound to the same `attempt_id`. Record the message ID and response evidence.
- **Proven definite rejection:** only a specifically documented response that proves Telegram did not accept the message. Retry policy is separate and must be explicit.
- **Ambiguous:** timeout, connection reset, process loss, malformed response, missing message/chat identity, unexpected response shape, or any result where acceptance cannot be excluded.

Do not classify all HTTP errors as definite rejection. Do not treat a generic exception as proof of non-acceptance.

## 5. Late success reconciliation

A late response may be considered only when all of the following hold:

1. Delivery is currently `UNKNOWN`.
2. The response is bound to an existing immutable `attempt_id` for that exact delivery.
3. The attempt was previously recorded as `EXPIRED_UNKNOWN` or `AMBIGUOUS`, not superseded by a later attempt.
4. The Telegram response passes the reviewed acceptance classifier.
5. The returned chat ID matches the destination configuration that was used for that attempt.
6. The message ID is valid and not already associated with another delivery.
7. No conflicting success evidence exists.
8. The evidence is durably recorded in an append-only reconciliation audit record.

If any condition is missing or conflicts, leave the delivery `UNKNOWN` or move it to `QUARANTINED` under explicit operator policy.

A successful reconciliation transaction should atomically:
- record the late response evidence against the exact attempt;
- transition that attempt to `ACCEPTED`;
- transition the matching delivery from `UNKNOWN` to `SENT`;
- persist the Telegram message ID and sent timestamp;
- append a reconciliation audit row containing actor, reason, evidence reference/digest, and previous/new states.

The update must be conditional on the exact `delivery_id`, `current_attempt_id`, `status='UNKNOWN'`, and attempt state. It must not modify a different attempt or delivery. If any conditional update fails, the batch must not partially commit.

**No send operation is part of reconciliation.** It only records evidence of a send that already occurred.

## 6. Superseded attempts and conflict handling

An `UNKNOWN` delivery must not be automatically retried, so it cannot acquire a newer attempt through ordinary claim logic. If a future operator-authorized process explicitly permits a new attempt after a documented reconciliation decision, the prior attempt must first be resolved or quarantined, and the decision must be auditable. Never silently replace `current_attempt_id`.

If two distinct Telegram message IDs are presented for one attempt, or one message ID is claimed by two deliveries, quarantine both affected records pending review. Do not choose the first evidence item.

## 7. Required synthetic tests before repository implementation

The future implementation must test at least:

1. Claim commits delivery and attempt row together.
2. Failed conditional claim creates no attempt row.
3. Attempt insert failure rolls back the delivery claim.
4. Normal success under the active lease updates the exact attempt and delivery.
5. Expiry preserves attempt identity while clearing active lease fields.
6. A valid late success for the exact expired attempt reconciles `UNKNOWN` to `SENT`.
7. Wrong attempt ID, delivery ID, idempotency key, destination, chat ID, or message ID fails closed.
8. A late response after a newer attempt exists is rejected/quarantined.
9. Duplicate identical reconciliation is idempotent and does not create duplicate audit rows.
10. Conflicting message IDs quarantine rather than overwrite.
11. Two reconcilers racing produce one committed result.
12. Reconciliation never calls Telegram and never returns a sendable state.

## 8. Open decisions before implementation

- The official Telegram response contract is documented in `docs/signals/NEXORA_TELEGRAM_SEND_RESPONSE_EVIDENCE_CONTRACT.md`; it requires a complete `ok=true` envelope, positive `message_id`, exact configured `chat.id`, expected `chat.type`, positive `date`, and attempt-context binding. Review that contract before implementation.
- Define how response evidence is durably retained and redacted. A digest alone cannot independently reconstruct or validate a response.
- Decide whether the audit table stores a bounded redacted response envelope or an immutable evidence reference in a separately controlled store.
- Define operator identity and authorization for manual evidence.
- Define the unique scope for Telegram message IDs and conflict checks.
- Review D1 batch semantics and conditional update behavior on the actual Cloudflare D1 platform.
- Version the migration and repository contract; do not mutate migration `0004` after it has been shared.

## 9. Explicit non-authorization

This design does not authorize:
- creating or applying a migration;
- modifying the current repository implementation;
- connecting a Worker or Telegram sender;
- making operator reconciliation decisions;
- changing any production state;
- publishing trading signals or merging the draft PR.

The current safe behavior remains: an expired or ambiguous delivery stays `UNKNOWN` until a separately reviewed evidence-based reconciliation path exists.


## 10. Telegram response evidence contract

The official Telegram Bot API response fields and the acceptance/failure classification are specified in `docs/signals/NEXORA_TELEGRAM_SEND_RESPONSE_EVIDENCE_CONTRACT.md`.

Important correction to message identity: Telegram defines `Message.message_id` as unique inside its chat. Any message collision check must therefore use the composite `(telegram_chat_id, telegram_message_id)`, not a globally unique message ID.

The Bot API does not echo a NEXORA attempt ID. Late-response correlation must be proven by NEXORA's own in-flight attempt context and durable evidence. If that context/evidence is absent after process loss, the delivery remains `UNKNOWN`.


## 11. Isolated Telegram response classifier

The source-aligned response contract now has a pure synthetic implementation:
- `src/signals/telegram-send-response-evidence.mjs`
- `tests/fixtures/signals/telegram-send-response-evidence-fixtures.json`
- `tests/signals/telegram-send-response-evidence.test.mjs`

It validates a complete response against an explicit attempt context, returns `ACCEPTED`, `DEFINITELY_REJECTED`, `AMBIGUOUS`, or `QUARANTINED`, and includes chat-scoped message identity and a late-success eligibility gate. It has no network, persistence, retry, or Telegram send behavior.

This is not the attempt ledger implementation. Durable attempt creation, Worker response capture, D1 transactions, reconciliation audit storage, and production integration remain unimplemented and unauthorized. Run the new test file locally before any further design step.
