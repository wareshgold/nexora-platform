# V3.1 Source-Record Quarantine and Complete-Acknowledgement Design (Draft)

**Status:** Design proposal only; unresolved and not canonical. No migration, route, relay, or production behavior is changed by this document.

## 1. Problem to solve

The compatibility audit records 176 valid complete JSONL records in the operator-supplied aligned sample. The current adapter accepts 55 of them and quarantines 121 unsupported event types. The current route returns HTTP 207 / `ok:false` for partial ingestion, while migration 0008 has no durable source-record quarantine store. The relay must not advance on that response, and must not filter the unsupported records locally.

A safe relay requires durable evidence for every complete source record before acknowledging the corresponding byte range.

## 2. Separate the evidence layers

The design should distinguish three related but different records:

1. **Source-record evidence:** exact source bytes for every complete JSONL line, including its newline bytes, exact byte start/end offsets, source identity, SHA-256, and parsed event type only when safely available.
2. **Lifecycle projection evidence:** the existing semantic projection for event types explicitly supported by the reviewed adapter. This remains a separate table and does not reinterpret unknown events.
3. **Quarantine evidence:** a durable disposition for valid but unsupported event types and other safely classifiable non-projectable records, linked to the exact source-record evidence and a reason code.

The current parser stores `raw_line` without the newline bytes. Before operational use, the source-record representation must preserve the entire original byte range, including CRLF versus LF, not merely the decoded JSON object or normalized serialization.

Malformed complete lines remain fail-closed under the current parser contract. Whether a later design should durably quarantine malformed complete lines instead of halting is an explicit unresolved decision; do not silently change this behavior.

## 3. Candidate append-only storage model

The following are design-level entities, not approved schema names:

- **Source identity:** identifies one immutable file instance, not merely a path. The exact Windows file identity and rotation strategy still require local evidence and review.
- **Source record:** unique by source identity + start offset + end offset + raw-record SHA-256; stores lossless raw bytes, offsets, and a parse status.
- **Disposition:** exactly one of `ACCEPTED_PROJECTION` or `QUARANTINED` for each complete source record. A source record cannot silently disappear between those outcomes.
- **Projection link:** links accepted lifecycle evidence to its source-record row without changing the original bytes.
- **Quarantine reason:** explicit reason such as unsupported event type or invalid required projection fields. Reason codes must be source-/adapter-aligned and tested; this draft does not define a complete canonical list.
- **Batch receipt:** immutable record keyed by deterministic batch ID and bound to payload digest, source identity, start/end offsets, and reconciliation counters. Reusing the same batch ID with a different payload digest must be a conflict, not a new success.

All evidence and conflict records should be append-only. Exact table constraints, retention, indexes, and transaction boundaries need a separate migration review.

## 4. Candidate complete-acknowledgement semantics

A successful relay acknowledgement should mean **all complete source records in the declared byte range have durable evidence**, not that every record is a supported lifecycle event.

Candidate reconciliation invariants:

- `sourceReceived = sourceAccepted + sourceQuarantined`.
- Every source record has exactly one durable disposition.
- `sourceRecordInserted + sourceRecordDuplicates = sourceReceived`.
- `projectionInserted + projectionDuplicates = sourceAccepted`.
- `quarantineInserted + quarantineDuplicates = sourceQuarantined`.
- `conflicts = 0`.
- The server's batch receipt binds the exact batch ID, payload digest, source identity, start offset, and end offset.
- Replaying the same batch ID and same digest returns the same durable outcome without duplicating records.
- Replaying the same batch ID with a different digest is rejected and must not advance the checkpoint.

The exact response property names and whether quarantine-complete ingestion should use `sourceStatus=COMPLETE_WITH_QUARANTINE` or another status remain unresolved. Do not make the current `ok:true` / HTTP 200 semantics mean "no quarantined event" if the intended meaning is instead "all source records durably accounted for."

A client may advance only after a complete HTTP 200 response whose batch identity, source range, payload digest, and all reconciliation counters match the one in-flight batch. HTTP 207, partial outcomes, conflicts, malformed responses, timeouts, and transport ambiguity do not advance the cursor.

## 5. Retry and crash recovery

- The relay retains the exact in-flight batch payload and deterministic batch ID until a complete acknowledgement is received.
- After an ambiguous timeout, it retries the identical batch, not a reconstructed batch from a changed source file.
- The server's durable batch receipt and source-record uniqueness make replay idempotent.
- If the source identity, prefix fingerprint, or bytes in the in-flight range change, the relay stops and requires operator review.
- The checkpoint advances atomically only after the matching durable batch receipt is verified.
- A lost checkpoint with an existing server receipt requires a read-only reconciliation path; do not guess the next offset or resend a different range.

## 6. Synthetic test matrix required before implementation

1. All supported sample records become projection evidence and source-record evidence.
2. Every unsupported event type becomes raw source-record + quarantine evidence; none is discarded or projected.
3. Mixed accepted/quarantined batches reconcile to the exact source-record count.
4. Duplicate batch with identical digest returns identical receipt and no duplicate source records.
5. Same batch ID with different digest conflicts.
6. Same source range with different raw bytes conflicts.
7. LF and CRLF records preserve their exact original bytes and offsets.
8. Missing source records, duplicate dispositions, or a record in both accepted and quarantine fail closed.
9. Timeout after server commit followed by exact replay returns the same receipt.
10. Partial server write cannot produce a complete acknowledgement.
11. Malformed complete record follows the separately approved policy; until then, existing fail-closed behavior remains.
12. No route is exposed unless the explicit opt-in and authorization gates are independently approved.

## 7. Decisions still open

- Exact Windows file-instance identity and rotation handling.
- Whether malformed complete records remain a hard stop or can be durably quarantined.
- Whether source-record evidence stores raw bytes directly or a lossless base64 representation.
- Canonical reason-code vocabulary and which adapter validation failures are quarantine-eligible.
- Exact server receipt schema and response fields.
- Atomic D1 transaction/batch strategy for source records, projections, quarantine, conflicts, and receipt.
- Retention and access controls for raw event records, which may contain operational/account details.
- How the server's batch receipt is queried for recovery if the client checkpoint is lost.

## 8. Non-authorization

This draft does not authorize a migration, Worker route activation, D1 production write, credentials, live Runner file access, recurring relay, Telegram publication, PR merge, or any Runner/MT5 change. It does not make unsupported event types canonical or interpret their business meaning.

## 8. Research schema implementation (migration 0009)

The following storage decisions are now represented by the research-only migration
`db/migrations/0009_runner_source_record_quarantine_receipts.sql`:

- Exact source bytes are stored as SQLite BLOBs. The database checks that the BLOB
  length equals the half-open byte range `[byte_start, byte_end)`; parsed or
  normalized JSON is not substituted for source bytes.
- Source identity is an opaque file-generation identifier supplied by the
  collector. This migration does not invent or derive Windows file identity.
- The schema pins the source framing value to `JSONL`. Malformed complete lines
  remain fail-closed and are not admitted as ordinary quarantine records.
- Every persisted source record has one disposition:
  `ACCEPTED_PROJECTION` with a lifecycle evidence reference, or
  `QUARANTINED` with a separate durable quarantine row and reason code.
- Same-source overlapping byte ranges are rejected. Same-range/different-bytes
  conflicts and same-batch-ID/different-payload conflicts have append-only
  evidence tables.
- A batch receipt is insertable only when its source-record count, disposition
  counts, quarantine rows, byte-range coverage, and per-source cursor continuity
  reconcile. Receipt counters also enforce accepted/quarantined and
  inserted/duplicate equations.
- Evidence, quarantine, receipts, and conflict rows are protected by
  append-only triggers.

**Important boundary:** migration 0009 and its fixtures define and test the
storage contract only. They do not implement the D1 ingestion repository, atomic
D1 `batch()` orchestration, duplicate-resolution service, Admin response
attestation, or client recovery query. Those must be implemented and tested
before any relay can be connected. The migration is for isolated local/CI D1
only and has not been applied to remote D1.

