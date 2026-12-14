# NEXORA Durable Publication Authorization Ledger — Research Contract

**Status:** isolated research implementation; no production approval UI or route is enabled.  
**Branch:** `research/durable-publication-authorization-20261209`  
**Parent:** PR #25, Telegram Outbox delivery adapter.

## Purpose

This step closes the storage gap identified in the Telegram adapter review: an authorization callback returning `true` is not itself durable evidence. Migration `0010_durable_publication_authorization.sql` and `D1PublicationAuthorizationRepository` add a durable, append-only binding between an approval record and one exact Outbox delivery.

The binding covers:
- Outbox delivery ID and deterministic idempotency key.
- Source system, version, and event ID.
- Exact destination key.
- Immutable payload SHA-256.
- Approving Admin principal ID.
- SHA-256 digest of the independently retained human-approval evidence.
- Authorization and expiry timestamps.

A unique delivery constraint prevents the same authorization ledger from being rebound to a different delivery. A separate immutable reservation row records the first successful authorization check. The adapter then uses `claimAuthorizedDelivery`, which checks the ACTIVE authorization and exact reservation in the same SQL statement that changes the Outbox row to `SENDING`; a revocation committed before that atomic claim blocks the send.

## Repository operations

- `createAuthorization`: persists an approval record only when all supplied delivery/source/destination/payload fields exactly match an existing Outbox delivery in `RESERVED` or `FAILED_RETRYABLE` state. The DB trigger independently rechecks the binding.
- `reserveForDelivery`: checks the complete context, requires an active authorization, and creates one durable reservation. Concurrent identical calls converge on the same reservation; a different delivery cannot reuse it.
- `revokeAuthorization`: permits only the one-way `ACTIVE → REVOKED` transition. A revoked approval is denied on every subsequent authorization check, including after a prior reservation.
- DB triggers make approval identity immutable, reservations append-only, and audit rows append-only.
- The Outbox authorized-claim query requires the same delivery ID and idempotency key, and verifies the authorization is still ACTIVE at claim time. A revocation committed after the claim does not retroactively cancel an already-claimed send attempt; it blocks any later retry.

An approval that expires before its first reservation cannot be used. Once bound, the same approval may authorize a later retry of that same delivery after a definite Telegram rate-limit rejection, even if its original expiry time has passed. Revocation always blocks subsequent retries. The adapter continues to send only once per invocation and does not retry UNKNOWN outcomes.

## Adapter callback wiring boundary

PR #25's Admin route now passes the authenticated Admin context and the D1 binding to the injected authorization callback. A future isolated Worker composition can use the durable guard as follows:

```js
import { createD1PublicationAuthorizationGuard } from "../signals/d1-publication-authorization-repository.mjs";

const workerOptions = {
  enableTelegramOutboxDelivery: true,
  telegramOutboxDeliveryOptions: {
    authorizeDelivery: (deliveryContext, adminContext, db) =>
      createD1PublicationAuthorizationGuard({
        db,
        reservedByPrincipalId: adminContext.principalId,
      })(deliveryContext),
  },
};
```

This is a wiring example only. It assumes the corresponding authorization record was created by a separately authenticated human approval flow. This PR does **not** create that approval UI, endpoint, or operator workflow.

## Critical trust boundary

The repository does not decide whether an approval is genuinely human, informed, or valid. It stores the actor ID and evidence digest supplied by its caller. The future approval endpoint must authenticate the current Admin principal, require the explicit human action, bind the approval to the exact candidate and delivery, retain the underlying approval evidence, and only then call `createAuthorization`.

Do not expose `createAuthorization` as a generic API, accept an arbitrary client-supplied actor ID, or treat possession of an authorization ID as proof of approval. A hash is an integrity reference, not proof that the underlying approval occurred.

## Validation boundary

Synthetic tests use in-memory SQLite and the real migration/repository SQL. They cover exact binding, payload/source/destination mismatch, competing reservation calls, idempotent reservation, expiry, revocation, append-only constraints, Admin principal handoff, and the atomic Outbox claim/revocation race.

No Telegram API, remote D1, active Worker, production Admin account, customer channel, MT5/Runner, or deployment is accessed.

## Explicit non-goals

- No production approval UI, human authorization endpoint, or policy decision is implemented.
- No active Worker route is enabled by this branch.
- No remote D1 migration or Cloudflare deployment.
- No Telegram send, customer publication, signal generation, or BUY/SELL decision.
- No changes to PR #25, `develop`, SP2L Runner, MT5, or canonical strategy logic.
