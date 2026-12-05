# NEXORA Telegram Bot API Send-Response Evidence Contract

**Status:** Source-aligned contract with an isolated pure classifier and synthetic tests; no Worker/repository delivery integration.
**Source reviewed:** Official Telegram Bot API documentation, reviewed 2026-12-05.
**Scope:** Ordinary `sendMessage` publication to configured NEXORA Telegram channels.
**Production impact:** None. No Worker, database, Telegram call, Runner, migration, or publication behavior changed.

## 1. Official response contract

Official references:
- Bot API request/response format: https://core.telegram.org/bots/api#making-requests
- `sendMessage`: https://core.telegram.org/bots/api#sendmessage
- `Message`: https://core.telegram.org/bots/api#message
- `Chat`: https://core.telegram.org/bots/api#chat
- `ResponseParameters`: https://core.telegram.org/bots/api#responseparameters

The Bot API response is a JSON object with a Boolean `ok` field. On success, `ok=true` and `result` contains the method result. On failure, `ok=false`, with optional `description`, `error_code`, and `parameters`. Telegram explicitly notes that `error_code` contents are subject to change.

For `sendMessage`, the successful result is a `Message` object. Relevant fields:
- `result.message_id`: Integer unique only inside that chat. Telegram documents special cases where it can be `0` for a message automatically scheduled rather than immediately sent.
- `result.chat.id`: Integer identifying the chat. Telegram says it may exceed 32-bit range but has at most 52 significant bits; a signed 64-bit integer or JavaScript number can represent it safely.
- `result.chat.type`: chat type, including `channel` and `supergroup`.
- `result.date`: positive Unix timestamp.
- `result.from`: optional and may be absent for messages sent to channels; it is not a required success field.

`ResponseParameters.retry_after`, when present, is the number of seconds to wait after exceeding flood control. This is a documented retry hint, not a general guarantee that arbitrary errors are retryable.

## 2. Acceptance evidence for NEXORA ordinary channel publication

For this project, classify a send attempt as **ACCEPTED** only if all of these conditions hold:

1. The adapter received a complete response body from the configured HTTPS Telegram Bot API endpoint for the in-flight request.
2. The body parses as a JSON object and `ok === true`.
3. `result` is an object representing the expected `Message`.
4. `result.message_id` is an integer greater than zero. Reject `0` for ordinary immediate channel publication because Telegram documents that value for certain automatically scheduled messages.
5. `result.chat.id` is a valid safe integer and exactly equals the canonical numeric chat ID resolved for the destination at the time of this attempt. Do not compare only usernames, titles, or symbolic destination keys.
6. `result.chat.type` matches the configured expected type for that destination. NEXORA channel destinations should be configured as `channel`; do not infer the expected type from the response itself.
7. `result.date` is a positive integer.
8. The adapter binds the response to the exact in-flight `attempt_id`, delivery row, destination key, resolved chat ID, and payload digest held by that invocation.
9. No protocol contradiction exists, such as a non-success HTTP status paired with an `ok=true` envelope, a truncated body, or an unexpected response shape.

Do not require `result.from`; Telegram documents that it may be absent for channel messages.

Persist the Telegram message identity as the composite `(telegram_chat_id, telegram_message_id)`. **Do not assume `message_id` is globally unique:** the Bot API defines it as unique inside its chat. Any uniqueness constraint or conflict check must use the composite scope.

## 3. Failure and ambiguity classification

| Observed result | Classification | Automatic retry |
|---|---|---|
| Complete, valid `ok=true` envelope and every acceptance field above passes | `ACCEPTED` | No |
| Complete, valid Telegram `ok=false` envelope received from the configured HTTPS endpoint, with no protocol contradiction | `DEFINITELY_REJECTED` | No, unless a separately reviewed retry policy allows the specific condition |
| Valid `ok=false` envelope with a valid `parameters.retry_after` | `DEFINITELY_REJECTED` with explicit flood-control delay | Potentially, only after that delay and under bounded retry policy |
| Timeout, connection reset, DNS/TLS failure after request may have been transmitted, process loss, or response body unavailable/truncated | `AMBIGUOUS` | No |
| Invalid JSON, missing/non-Boolean `ok`, malformed envelope, contradictory HTTP status/envelope, or unexpected result shape | `AMBIGUOUS` | No |
| `ok=true` but missing/invalid `message_id`, `chat.id`, expected chat type, or valid date | `AMBIGUOUS` / quarantine | No |
| Chat ID mismatch or destination mapping changed during the attempt | `QUARANTINED` | No |
| A generic exception without proof that the request was never transmitted | `AMBIGUOUS` | No |

Important distinctions:
- Do not use HTTP status alone as proof that Telegram accepted or rejected the message.
- Do not treat every `ok=false` as retryable. `error_code` is explicitly subject to change.
- `retry_after` is a documented wait interval for flood control; it does not justify retrying unrelated failures.
- A failure before any request bytes could have been transmitted can be classified as `NOT_ATTEMPTED_PROVEN` only if the transport layer provides reliable evidence of that fact. Otherwise remain conservative and use `AMBIGUOUS`.
- No application-level idempotency key is documented for `sendMessage`; this contract does not create exactly-once delivery.

## 4. Binding a response to an attempt

Telegram does not echo a NEXORA `attempt_id`, idempotency key, or client request ID in the `sendMessage` response.

Therefore, the response-to-attempt link is established by NEXORA's own execution record, not by Telegram:
- Generate the immutable `attempt_id` before the claim transaction.
- Persist the attempt row and lease before external I/O.
- Keep the exact `attempt_id`, delivery ID, destination key, resolved numeric chat ID, and payload digest in the request invocation context.
- When a complete response arrives, persist a normalized response record referencing that same attempt ID.
- Store the HTTP status, response-received timestamp, response-body SHA-256, `ok`, `message_id`, `chat.id`, `chat.type`, and `date`; avoid storing bot tokens, webhook secrets, or unnecessary message text.
- Preserve sufficient bounded, redacted response evidence to audit the normalized fields. A hash alone is not enough to independently inspect what was received.
- Treat this as application audit evidence protected by the Worker/D1 trust boundary, not as a Telegram-signed receipt.

A late response can be bound to the exact attempt only if the original invocation still has its attempt context or an independently durable transport record carries that context. A response cannot be reconstructed merely because a process restarted. If no such evidence survives, leave the delivery `UNKNOWN`.

## 5. Late success after lease expiry

If a Worker invocation is still alive and receives a valid success response after the delivery lease has already expired:
- Do not call `markSent` with the stale lease token; the current repository correctly rejects it.
- Do not claim a new lease or resend.
- Record a late-response evidence candidate against the immutable `attempt_id` in a separately authorized reconciliation path.
- Reconcile only if delivery status, attempt identity, configured destination, returned chat identity, message identity, and audit evidence all match.
- Use conditional atomic updates so that the exact `UNKNOWN` delivery and exact attempt transition together; conflicting or duplicate evidence must quarantine rather than overwrite.

If the process died and no response evidence was durably captured, the state remains `UNKNOWN`. Do not claim that Telegram provides a way to query an outgoing bot message by a client-generated request ID; the reviewed Bot API contract does not define one.

## 6. Required synthetic contract tests

Before implementation, add tests for:
1. Valid success with positive message ID, exact chat ID/type, and positive date.
2. `message_id=0` is not accepted as an ordinary published channel message.
3. `from` absent remains acceptable for a channel message.
4. Message ID uniqueness is scoped by chat ID, not globally.
5. Exact chat ID mismatch quarantines.
6. Wrong chat type quarantines.
7. `ok=false` with a complete valid envelope is definite rejection, not success.
8. `retry_after` is honored as a delay and is not generalized to all errors.
9. Unknown `error_code` is not itself a retry policy.
10. Timeout, truncated body, malformed JSON, and HTTP/envelope contradiction are ambiguous.
11. Missing attempt context cannot be reconciled as late success.
12. A late response tied to the exact attempt cannot trigger a Telegram send.
13. Duplicate identical evidence is idempotent.
14. Conflicting message IDs for one attempt, or the same chat/message pair claimed by different deliveries, quarantine.
15. Response evidence never contains bot tokens, webhook secrets, or unnecessary message text.

## 7. Isolated research implementation

A pure, side-effect-free classifier and synthetic fixtures now exist:
- `src/signals/telegram-send-response-evidence.mjs`
- `tests/fixtures/signals/telegram-send-response-evidence-fixtures.json`
- `tests/signals/telegram-send-response-evidence.test.mjs`

The classifier validates a supplied, already-received response and supplied attempt context. It does not perform fetch, persist evidence, send, retry, reserve attempts, or update delivery state. It returns only normalized identity fields, not raw Telegram message text or credentials.

The module also provides:
- chat-scoped message identity keys;
- duplicate/conflict classification for an existing identity claim;
- a pure late-success eligibility gate requiring the exact durable attempt context.

The fixtures are explicitly synthetic and research-only. They do not prove Cloudflare Worker transport behavior, D1 transaction semantics, or production correctness. Local execution of the new Node test file is still required.

## 8. Remaining decisions

- Decide the bounded redacted response-evidence representation and retention period.
- Decide how to prove a request was not transmitted before using `NOT_ATTEMPTED_PROVEN`.
- Define the allowlist of retryable `ok=false` conditions beyond the documented flood-control `retry_after`, if any.
- Confirm the exact destination-to-chat-ID/type configuration at integration time.
- Review actual Cloudflare Worker fetch behavior and D1 conditional batch semantics with adapter-level tests.
- Keep the attempt-ledger migration separate and versioned; do not modify an already shared migration.

## 9. Explicit non-authorization

This contract and isolated classifier are research-only. They do not authorize applying a migration, integrating the classifier into the delivery repository or Worker, deploying or changing the active Worker, sending Telegram messages, connecting the Runner, publishing signals, or merging the draft PR.
