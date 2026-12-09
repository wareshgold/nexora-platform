# NEXORA Admin Publication Approval Workflow — Research Contract

**Status:** isolated research implementation; disabled by default.  
**Parent:** PR #27 (immutable approval evidence).  
**Scope:** owner-only candidate preview and explicit authorization creation.  
**Out of scope:** Telegram delivery, UI composition, production activation, remote D1, deployment.

## Routes

When `createNexoraWorker` is constructed with `enablePublicationApproval: true`, it registers two exact Admin API routes:

- `GET /admin/api/signals/outbox/candidate?idempotencyKey=...`
- `POST /admin/api/signals/outbox/authorize`

Both are registered in the existing exact-route Admin authorization middleware with the `owner` role. The existing Cloudflare Access assertion, active Admin lookup, session cookie, session identity match, and CSRF/Origin checks remain in front of the handler. POST requests require the session-bound CSRF token.

The feature is not registered unless the explicit option is true. No active Worker configuration is changed.

## Preview behavior

The preview route reloads the Outbox delivery and source event directly from D1. It verifies:
- delivery is in `RESERVED` or `FAILED_RETRYABLE`;
- destination is one of the four configured NEXORA channel keys;
- payload JSON is valid and contains only the supported `text` and optional `parseMode` fields;
- message text and parse mode satisfy the delivery adapter's supported limits;
- the SHA-256 of the stored payload JSON equals the immutable event digest.

The response displays exact destination key, source identifiers, status, payload text/parse mode, payload digest, and a candidate fingerprint. The fingerprint binds the delivery ID, idempotency key, destination, current state, source identifiers, payload digest, and exact stored payload JSON.

## Explicit authorization behavior

The POST request must contain:
- exact idempotency key;
- candidate fingerprint returned by preview;
- exact typed phrase `APPROVE EXACT PUBLICATION`;
- non-empty operator reason (3–240 characters);
- explicit UTC expiry timestamp later than the server-generated approval timestamp.

The handler reloads the candidate and rejects stale fingerprints. It never accepts the actor principal ID, payload digest, source, or destination from the browser as authoritative. Actor identity comes only from the authenticated Admin middleware context. Approval timestamp and evidence digest are generated server-side.

The canonical evidence JSON records the authenticated principal, confirmation phrase, reason, approval and expiry timestamps, candidate fingerprint, source binding, destination, payload digest, and exact payload content. The server hashes this JSON and persists both evidence and digest using `D1PublicationAuthorizationRepository`.

Expiry is explicit in the approval request; no hidden default lifetime is invented by this implementation. The operator-facing UI must display the chosen expiry before confirmation.

## Safety boundaries

- This module creates authorization only; it does not call Telegram or the delivery adapter.
- Approval alone does not reserve or send. Delivery remains a separate operation and requires the durable reservation / atomic authorized claim.
- The route is disabled by default and only registered through an explicit Worker construction option.
- No UI, production route activation, remote D1 migration, deployment, Telegram send, customer post, or production Worker change is included.
- A later UI must show the full candidate and expiry, require an explicit confirmation gesture, and display the resulting authorization ID and digest.
