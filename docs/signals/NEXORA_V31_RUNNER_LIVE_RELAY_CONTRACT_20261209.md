# NEXORA V3.1 Runner Live Relay — Research Contract

**Status:** design-only contract; no local watcher, network upload, Worker route change, D1 write, deployment, or Telegram delivery is enabled.  
**Branch:** `research/v31-runner-live-relay-contract-20261209`  
**Parent:** V3.1 Runner signal adapter PR #31, head `1945e7e8722da4f86514170a3f4255cfbfcebab794794d16fc0ab2f7c8abd0d9`.

## 1. Objective and boundary

Provide a controlled, restart-safe handoff from the already-running Windows Runner event file to NEXORA's existing Admin-only Runner lifecycle ingestion boundary.

The relay is a separate process. It MUST:
- open the Runner event source read-only;
- never import, invoke, or modify Runner/MT5 code;
- never connect to MT5 or inspect terminal state;
- never write into, rename, truncate, rotate, or lock the source log in a way that changes Runner behavior;
- never create a BUY/SELL decision or reinterpret strategy geometry;
- never create a signal Outbox row, authorize publication, or send Telegram;
- upload only complete, validated source events to the existing opt-in Admin ingestion endpoint;
- fail closed on uncertainty.

Cloudflare Worker cannot read a file on the Windows host. A local relay is therefore required; no direct Worker-to-local-file assumption is permitted.

## 2. Existing NEXORA boundary (already implemented, not enabled)

The repository already contains:
- append-only evidence schema: `db/migrations/0008_runner_lifecycle_event_evidence.sql`;
- immutable evidence repository and ingestion service;
- Admin route: `POST /admin/api/reporting/runner-events/ingest`;
- local export extractor and bounded uploader:
  - `scripts/reporting/extract_runner_lifecycle_events.py`
  - `scripts/reporting/upload_runner_lifecycle_event_export.py`.

The route is opt-in and is not registered unless the Worker option `enableGoldReportingIngest: true` is explicitly enabled. The migration has not been remotely applied. The uploader documentation explicitly forbids use until the route and remote D1 migration have been independently reviewed and authorized.

This relay contract does not enable that option, apply a migration, deploy a Worker, or authorize an upload. It defines the next isolated engineering stage only.

## 3. Source framing must be attested before implementation

The Runner event file must be treated as an append-only byte stream. Its actual framing must be verified from a read-only sample before selecting the parser mode.

Supported implementation modes may be:
1. **JSONL mode:** one complete JSON object per newline-terminated record. A final record without its terminating newline is incomplete and MUST remain buffered.
2. **Concatenated/pretty-JSON mode:** complete root JSON objects may span lines. The parser must use a string/escape-aware brace scanner or an equivalent streaming JSON decoder; a newline is not a record boundary.

The relay MUST NOT guess between modes at runtime or silently fall back after a parse error. The selected mode is pinned in relay configuration and included in every export envelope. Malformed complete objects are quarantined. A trailing incomplete object is deferred, not quarantined, until the source advances or a rotation/truncation condition is detected.

No assumption about the file being pure JSONL is canonical until the source format has been inspected.

## 4. Cursor and checkpoint contract

The durable checkpoint is local relay state, stored outside the Runner directory and outside the event source. It records:
- schema version;
- canonical source path;
- source file identity (Windows volume/file identity where available; otherwise a documented fallback);
- pinned framing mode;
- last fully consumed byte offset;
- SHA-256 of the exact consumed prefix or a bounded rolling-prefix fingerprint strategy;
- last acknowledged batch identifier and event count;
- checkpoint update timestamp.

Rules:
- Offsets are byte offsets, never character offsets.
- Only complete event objects wholly ending at or before the read boundary may enter a batch.
- The checkpoint advances only after the server returns a fully accepted, complete response for that exact batch.
- A timeout, connection reset, redirect, malformed response, HTTP 207, non-2xx response, server conflict, or uncertain acknowledgement MUST NOT advance the checkpoint.
- Retrying an unacknowledged batch is allowed only because server-side exact-event replay is idempotent; the relay must retain the exact batch bytes and event ordering until resolved.
- Checkpoint writes use write-to-temp plus atomic replace, with restrictive local file permissions where supported.
- If checkpoint state is missing, corrupt, incompatible, or inconsistent with the source identity, the relay MUST stop. It must not silently start at EOF or replay from byte zero.
- If the source file identity changes, shrinks below the checkpoint, or its consumed-prefix fingerprint differs, stop and emit a local operator-visible rotation/truncation alarm. Never auto-reset the cursor.

## 5. Batching and acknowledgement

The existing Admin route bounds requests to 2 MiB and 500 events. The relay must stay below both limits with a safety margin; one event that cannot fit alone is quarantined locally and blocks automatic continuation until reviewed.

Every batch carries the existing account namespace and source metadata plus:
- relay protocol version;
- source file identity;
- framing mode;
- start and end byte offsets;
- source prefix fingerprint;
- deterministic batch ID derived from source identity, byte range, and exact event hashes;
- exact event objects in source order.

A batch is acknowledged only when all of the following are true:
- HTTPS endpoint origin is explicitly configured and passes strict origin validation;
- no redirect is followed;
- response is valid JSON;
- HTTP status is the route's complete-success status (currently 200);
- `ok === true`;
- `sourceStatus === "OK"`;
- `sourceQuarantined === 0`;
- `sourceReceived === sourceAccepted`;
- `conflicts === 0`;
- inserted + duplicates equals sourceAccepted.

A 207/partial response is not an acknowledgement. Stop and preserve the exact batch for investigation. Do not automatically continue to later batches.

## 6. Authentication and transport

Reuse the existing uploader's approved Cloudflare Access + Admin session + CSRF authentication model. Credentials must be read from process environment or a protected local secret source, never embedded in source, command-line arguments, exports, checkpoints, logs, or Git.

The relay must:
- use HTTPS only;
- pin the configured Worker origin and the exact ingestion path;
- reject userinfo, query strings, fragments, unexpected paths, and non-HTTPS URLs;
- disable redirects and automatic retries;
- use bounded connect/read timeouts and bounded response bodies;
- redact all credential values and session cookies from diagnostics;
- stop on transport ambiguity rather than guessing whether the server committed the batch.

The relay MUST NOT call any public, VIP, or Telegram endpoint.

## 7. Idempotency and evidence integrity

The server-side event SHA-256 and uniqueness namespace remain authoritative. The relay batch ID is transport metadata, not a replacement for per-event hashes.

Exact replay of the same raw event in the same server/account namespace must resolve as a duplicate, not a second logical event. A same-hash/different-payload condition is a hard conflict and stops the relay. Different raw snapshots remain separate evidence according to the existing repository contract; the relay must not rewrite timestamps, normalize values, reorder keys in raw source objects, or manufacture missing identifiers.

The source event payload must be preserved exactly as parsed JSON evidence. Source file SHA-256, byte offsets, source identity, capture time, and relay version must be retained in a sidecar batch manifest for audit.

## 8. Operational state machine

Allowed relay states:
- `STOPPED`
- `SOURCE_READY`
- `READING_COMPLETE_RECORDS`
- `BATCH_READY`
- `UPLOAD_IN_FLIGHT`
- `ACKNOWLEDGED`
- `DEFERRED_INCOMPLETE_TAIL`
- `QUARANTINED`
- `HALTED_SOURCE_CHANGED`
- `HALTED_AMBIGUOUS_ACK`
- `HALTED_SERVER_CONFLICT`
- `HALTED_AUTH_OR_ROUTE_DISABLED`

Only `ACKNOWLEDGED` may commit a new checkpoint. Every other terminal/error state retains the prior checkpoint. Restart recovery begins from the last acknowledged offset and replays any unacknowledged retained batch exactly.

## 9. Shadow-only validation plan

Before any network use, the relay must pass synthetic tests for:
- one-line JSONL and multi-line/pretty JSON framing, as separately pinned modes;
- split writes where the final JSON object is incomplete at the first read;
- braces, escaped quotes, and backslashes inside JSON strings;
- duplicate events and deterministic batch IDs;
- process restart before upload, during upload, after server commit but before response, and after response before checkpoint replace;
- 200 complete acknowledgement versus 207 partial, 4xx, 5xx, redirect, timeout, invalid JSON, and transport reset;
- source truncation, rotation, replacement, and consumed-prefix mutation;
- corrupted/missing checkpoint and unsupported checkpoint schema;
- request byte/event limits and one oversized event;
- credential redaction and no-secret persistence;
- no Runner/MT5 imports, no source-file writes, no Telegram calls, and no publication flags.

Validation must use synthetic files and mocked HTTP only. It must not contact the deployed Worker or read the active Runner file.

## 10. Authorization gates

The following are separate, explicit owner approvals and are not implied by this contract or by merging a research PR:
1. inspect a read-only sample of the active source file to attest framing and file identity;
2. enable the Worker route and apply the migration to the intended remote D1 environment;
3. configure local relay credentials and endpoint;
4. run a bounded, operator-supervised shadow ingestion against the intended environment;
5. enable recurring background relay operation;
6. enable any signal Outbox projection or human approval workflow;
7. authorize any public/VIP Telegram publication.

Until those gates are independently approved, the relay remains synthetic-only and disconnected from the live Runner and deployed Worker.
