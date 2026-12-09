# NEXORA Telegram Outbox Delivery Adapter — Research Contract

**Status:** research implementation; not enabled in the active Worker.  
**Branch:** `research/telegram-outbox-delivery-adapter-20261209`  
**Base:** PR #24 head, stacked research work.

## Scope

This change adds a dependency-injected Telegram `sendMessage` transport adapter and an optional Admin route factory. It connects the existing D1 Outbox state machine to Telegram response classification without changing the Outbox schema or the active Worker.

The route is deliberately **not registered by default**. It is registered only when `createNexoraWorker` receives `enableTelegramOutboxDelivery: true` and a valid `telegramOutboxDeliveryOptions.authorizeDelivery` callback. The route requires the existing Admin Access/session/CSRF middleware and the `owner` role. Missing the callback causes Worker construction to fail closed.

## Required publication authorization

The route factory requires an `authorizeDelivery` callback. It must return exactly `true` only after independently verifying all of the following for the exact delivery:

- The source event is authentic, immutable, and eligible for publication.
- The rendered payload digest matches the authorized candidate.
- The exact destination key is authorized.
- A separate human publication authorization exists and is bound to the same source/candidate, delivery, destination, and payload digest.
- The authorization is current and has not been consumed, revoked, superseded, or used for another attempt.

A missing callback prevents route construction. Returning anything other than `true` prevents the Outbox claim and all network I/O. For a production implementation, the callback must atomically reserve the authorization against the exact idempotency key, source event, destination, and payload digest; repeated checks for that same key must be idempotent so a definite Telegram 429 can be retried, while the authorization cannot be reused for another delivery. The callback must not report success unless that durable reservation is proven. This repository branch does not invent or implement that production authorization store or transaction.

## Delivery behavior

1. Load the immutable Outbox event and destination row by the exact idempotency key.
2. Verify the stored payload digest and validate the Telegram text payload.
3. Invoke the publication authorizer before claiming the delivery.
4. Atomically claim one attempt through `D1SignalOutboxRepository`.
5. Send one Telegram `sendMessage` request using the secret `TELEGRAM_BOT_TOKEN`.
6. Require HTTP 200, `ok: true`, a positive message ID, the exact configured chat ID, and `chat.type=channel` before marking the delivery SENT.
7. Store the SHA-256 digest of the exact response text with the Outbox attempt evidence.

Destination IDs are supplied only through Worker secret/config bindings:

- `TELEGRAM_PUBLIC_FA_CHAT_ID`
- `TELEGRAM_VIP_FA_CHAT_ID`
- `TELEGRAM_PUBLIC_EN_CHAT_ID`
- `TELEGRAM_VIP_EN_CHAT_ID`

No destination ID or bot token is hard-coded.

## Failure and retry semantics

- Definite Telegram flood-control rejection (HTTP 429 with valid `parameters.retry_after`) is recorded as the existing explicit retryable rate-limit outcome.
- Other definite Telegram API rejections become terminal failures.
- Network errors, incomplete body reads, malformed envelopes, contradictory HTTP/application responses, and unexpected success status codes become UNKNOWN.
- A response accepted for a different chat identity is quarantined and never marked SENT.
- UNKNOWN is never automatically resent. The adapter performs no retry loop.
- If Telegram acceptance is observed but the lease transition fails, the adapter attempts only the repository's exact same-attempt late-success reconciliation. If that cannot be proven, it returns `ACCEPTED_UNRECORDED` for manual investigation.

## Worker integration boundary

Example wiring shape (not performed by this branch):

```js
const adminRoutes = createTelegramOutboxDeliveryAdminRoutes({
  authorizeDelivery: independentlyVerifiedPublicationAuthorization,
});

const worker = createNexoraWorker({
  dispatchTelegramUpdate,
  adminRoutes,
});
```

The callback above is intentionally a named placeholder, not a ready-to-use implementation. The adapter and the authorization callback are not transactionally coupled by this branch; therefore this branch alone is not production-safe. Do not wire this route to a live Worker until a durable one-time authorization reservation is implemented, its concurrency/rollback behavior is independently tested, destination bindings are verified, isolated D1 migration compatibility is confirmed, and a separate operator explicitly authorizes the deployment.

## Validation boundary

Tests use in-memory SQLite, synthetic payloads, and an injected mock transport. They do not call Telegram, read bot secrets, access remote D1, inspect MT5/Runner data, publish customer content, or deploy a Worker.

The earlier one-message Persian public-channel smoke test is separate evidence that the bot could send and delete one explicitly authorized test message. It does not validate this adapter or the full Worker-to-Telegram-to-D1 path.

## Explicit non-goals

- No active Worker route registration or deployment. The isolated Worker supports explicit opt-in only.
- No Cloudflare deployment or environment/secret changes.
- No remote or production D1 migration.
- No Telegram API call from tests.
- No report publication receipt or report supersession is created by this adapter.
- No signal generation, BUY/SELL decision, or publication authorization is created by AI.
- No changes to SP2L Runner, MT5, or canonical strategy logic.
