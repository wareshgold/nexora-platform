# Telegram Webhook Delivery Contract

**Status:** Design contract for isolated implementation  
**Current production Worker:** Not changed  
**Upstream reference:** `43f8936393ec4bbc06a9e7fb3e267eed766a3541`

## 1. Request gate order

For `POST /telegram/webhook`, process in this order:

1. Require the exact configured `X-Telegram-Bot-Api-Secret-Token` header.
2. Reject immediately if the configured secret is absent or invalid; do not parse JSON or access D1.
3. Enforce content type and request byte-size limits.
4. Parse JSON and validate the Telegram update envelope and integer `update_id`.
5. Atomically claim the update ID in D1.
6. Only the successful claimant may dispatch the update.
7. Persist terminal processing outcome and safe correlation metadata.
8. Return a 2xx response only after the update has reached a durable accepted/processed state.

The shared secret helper in `src/security/webhook-auth.mjs` implements only step 1. Route integration and request-size limits remain pending.

## 2. Idempotency state machine

Recommended states:

- `received`: authenticated and durably recorded.
- `processing`: claimed by one worker with a lease token and expiry.
- `processed`: handler completed successfully.
- `failed_retryable`: transient failure; eligible for controlled retry after backoff.
- `failed_terminal`: invalid or permanently rejected update; no automatic retry.

Required fields: Telegram `update_id` unique key, status, attempt count, lease owner/token, lease expiry, received/updated/processed timestamps, and a redacted error code.

A unique constraint on `update_id` prevents duplicate inserts. Claiming must be a single atomic conditional update (or equivalent D1 transaction) that succeeds for one worker only. An in-memory lock is not sufficient in Cloudflare Workers.

## 3. Crash and retry behavior

- Crash before durable insert: Telegram may retry; the next request can insert and process.
- Crash after insert but before claim: a later request/worker may claim the received row.
- Crash during processing: lease expiry permits a later worker to reclaim the row; handler side effects must themselves be idempotent or use an outbox.
- Duplicate update after processed: return 2xx without dispatching again.
- Transient processing failure: record retryable state and controlled backoff; do not create an unbounded retry loop.
- Invalid update: record a safe terminal failure where possible; avoid repeated expensive parsing.

## 4. Side-effect discipline

A database claim alone cannot guarantee exactly-once Telegram sends if a worker crashes after the provider accepts a send but before the local database records success. For externally visible side effects:

- Persist an outbox intent before sending.
- Assign a stable idempotency key to each logical delivery.
- Persist provider response/message ID and delivery status.
- Retry only according to explicit delivery semantics.
- Where the Telegram API offers no idempotency key for a specific send method, acknowledge that exactly-once delivery cannot be guaranteed; design for at-least-once with duplicate detection/mitigation and transparent audit state.

## 5. Response semantics

- Invalid secret: 401/403; no JSON parse or side effect.
- Invalid content type/oversized/malformed envelope: 4xx; no handler dispatch.
- Duplicate already processed update: 2xx, no dispatch.
- Durably accepted update with asynchronous processing: 2xx only after durable queue/outbox record exists.
- Transient failure before durable acceptance: 5xx so Telegram can retry.
- Do not claim unconditional 200 while exceptions can escape.

## 6. Required tests

- Missing, incorrect, empty configured, and correct secret.
- Invalid secret produces zero D1 calls and zero handler calls.
- Malformed JSON, invalid update ID, wrong content type, and oversized body.
- Same update delivered twice; handler side effect occurs once.
- Two concurrent workers race to claim one update; exactly one claim succeeds.
- Lease expiry and recovery after worker crash.
- Handler transient and terminal failures.
- Crash after provider send but before local completion; retry behavior matches documented at-least-once semantics.
- Duplicate update returns 2xx without reprocessing.

No webhook URL, Telegram configuration, production secret, or active Worker has been changed.

## 7. Implemented isolated components

The feature branch now contains `createTelegramWebhookHandler` and `D1SecurityRepository.claimUpdate/markProcessed/markFailed`. The handler checks the secret before body access, bounds the streamed request body, validates the update envelope, and uses a lease token for state transitions. The repository uses a conditional SQLite upsert with lease expiry and retryable-failure handling.

The branch also contains per-recipient delivery orchestration and D1 lease methods. Delivery retry backoff and a configurable attempt cap are enforced at repository level. These components are covered by SQLite-backed repository tests and unit tests, but are not yet wired to a Worker route or Cron Trigger.

Exactly-once provider delivery is still not guaranteed: if Telegram accepts a send and the Worker crashes before persisting the provider message ID, a later recovery can repeat the external side effect. A durable outbox and reconciliation policy remain required.
