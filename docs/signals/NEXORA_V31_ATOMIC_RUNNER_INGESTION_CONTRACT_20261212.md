# V3.1 Atomic Runner Ingestion Contract

Status: research-only implementation contract for branch `research/v31-atomic-ingest-receipts-20261212`.
No live Runner, Worker activation, remote D1 migration, deployment, or Telegram delivery is authorized by this document.

## 1. Required envelope

The ingest request MUST carry:

- `account.serverNamespace` and `account.accountFingerprint`.
- `relay.protocolVersion = 1`, `relay.batchId`.
- HTTP header `X-NEXORA-Payload-SHA256` containing the lowercase hexadecimal SHA-256 digest of the exact request-body bytes.
- `relay.sourceIdentity`, `relay.framingMode = JSONL`.
- `relay.startOffset`, `relay.endOffset`.
- One source-record item for every complete newline-terminated source record, in byte order:
  `byteStart`, `byteEnd`, `rawRecordBase64`, `rawRecordSha256`, and the parsed JSON object.
- The server-side reviewed adapter classifies each valid JSON object exactly once as `ACCEPTED_PROJECTION` or `QUARANTINED`. The client MUST NOT choose or override the disposition. Unknown event types and invalid event projections are quarantined, never silently dropped or reinterpreted.
- Malformed complete JSON, invalid UTF-8, and non-object JSON remain fail-closed and reject the entire batch; they are not ordinary quarantine records. An incomplete trailing line is not part of the batch.

The payload digest is carried in the HTTP header `X-NEXORA-Payload-SHA256`, not inside the JSON body. This avoids a self-referential digest. The Worker MUST read the request body as raw bytes, calculate SHA-256 over those exact bytes before decoding or parsing, and compare the result with the header. The relay must calculate the digest over the exact serialized body bytes it sends. Neither side may parse and reserialize the JSON before hashing. The validated digest is persisted in the durable receipt and returned in the ACK.

## 2. Source byte evidence

Offsets are half-open byte ranges [start,end). `rawRecordBase64` decodes to the exact source bytes belonging to that record, including the line terminator. The byte length MUST equal end-start. The raw-record SHA-256 is calculated over those exact bytes. JSON parsing may use a separate view with the LF and optional CR removed; evidence bytes must not be normalized.

Records in a batch must be ordered, contiguous, non-overlapping, and cover exactly [startOffset,endOffset). A partial trailing line is deferred and is not included in this batch or its consumed end offset.

## 3. Persistence invariants

Migration 0009 is the durable schema contract:

- Every source record has one immutable row in `runner_source_record_evidence`.
- Accepted records link to exactly one existing or newly inserted `runner_lifecycle_event_evidence` projection.
- Quarantined records link to exactly one row in `runner_source_record_quarantine`.
- Every source record belongs to the same batch receipt.
- A receipt is inserted only after all source rows and dispositions exist and its SQL reconciliation trigger accepts the counts, byte range, and contiguous source cursor.
- Any write failure means no complete ACK. The implementation must use D1 `batch()` (transactional batch) for the ordered statements and must not emulate atomicity with independent per-record `run()` calls.

The batch operation must be bounded by request bytes, record count, and D1 statement limits. If a batch cannot fit safely, it must be rejected before persistence; it must not be silently split under one batch ID.

## 4. Idempotency and conflicts

- Same batch ID + same payload digest + same source identity/range/account: return the already committed receipt without reinserting evidence.
- Same batch ID with a different digest or identity/range/account: record a durable batch conflict where possible and reject; never return complete ACK.
- Same source range with different raw-record digest: durable source conflict and reject.
- A source record already present with identical bytes and exact range is a duplicate only if its durable disposition and projection/quarantine linkage are consistent.
- Overlapping, non-contiguous, out-of-order, or cursor-gap ranges are rejected.
- Conflicts are never counted as duplicates.

## 5. Response / ACK

A complete response is HTTP 200 and includes:

```json
{
  "ok": true,
  "complete": true,
  "receipt": {
    "batchId": "<64 lowercase hex>",
    "payloadSha256": "<64 lowercase hex>",
    "sourceIdentity": "<stable source identity>",
    "framingMode": "JSONL",
    "startOffset": 0,
    "endOffset": 1234,
    "sourceReceived": 10,
    "sourceAccepted": 8,
    "sourceQuarantined": 2,
    "sourceRecordsInserted": 10,
    "sourceRecordsDuplicated": 0,
    "projectionsInserted": 8,
    "projectionsDuplicated": 0,
    "quarantinesInserted": 2,
    "quarantinesDuplicated": 0,
    "conflicts": 0
  }
}
```

Values above are illustrative only. The server response must be populated from the committed D1 receipt, not reconstructed from untrusted request counts.

HTTP 207, any non-200 response, missing receipt, digest/identity/range mismatch, nonzero conflict count, or any failed reconciliation is NOT a complete ACK. A batch containing quarantined records may still be transport-complete if every source record has a durable disposition and the receipt reconciles exactly; data quality remains separately visible.

## 6. Checkpoint gate

The relay may atomically advance its checkpoint to `endOffset` only after validating the complete receipt against the exact in-flight batch, including batch ID, exact-body digest from `X-NEXORA-Payload-SHA256`, source identity, framing, byte range, and all counts. On timeout or uncertain transport outcome, retry the exact same body and batch ID. Never construct a new batch from the same bytes until the prior outcome is resolved.

## 7. Required synthetic integration tests

1. All 176 aligned fixture records receive exactly one durable disposition; the known sample classification (55 accepted / 121 quarantined) is preserved without changing event semantics.
2. Every raw BLOB is byte-identical to the fixture slice and matches its half-open offsets and SHA-256.
3. Same-body retry returns the original receipt and creates no extra source, projection, or quarantine rows.
4. Same batch ID with changed body digest is rejected and recorded as a batch conflict.
5. Same source range with changed bytes is rejected and recorded as a source conflict.
6. Any failure before receipt commit produces no complete ACK and no checkpoint advancement.
7. Receipt trigger rejects missing records, incorrect counts, gaps, overlaps, and cursor discontinuity.
8. HTTP 207 and malformed/mismatched receipts never advance checkpoint.
9. Route permission, request size, record-count bounds, and audit-write failure remain fail-closed.
10. The Worker route remains disabled unless its existing explicit opt-in is enabled; tests must prove default-off behavior.

## 8. Explicit non-goals

No live filesystem watcher, HTTP relay client, schedule, production Worker activation, remote D1 migration, deployment, Telegram send, signal publication, Runner modification, or MT5 connection is part of this work.
