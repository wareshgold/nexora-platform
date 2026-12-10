# V3.1 Runner JSONL Relay Core — Synthetic Stage

**Status:** research-only implementation primitives. No watcher, network client, live source access, Worker activation, D1 write, or Telegram delivery.

## Evidence boundary

A read-only aligned tail sample of the active event file was reported as 176 valid JSON objects, 0 invalid records, newline-terminated. The sample began mid-record, so only the aligned complete records support JSONL framing. This does not establish whole-file integrity or source immutability.

The existing export extractor scans mixed/pretty JSON objects and is not silently repurposed. This isolated module pins JSONL mode and treats each newline-terminated line as one JSON object.

## Implemented synthetic primitives

- Strict UTF-8 JSONL parser; only newline-terminated objects are complete.
- Incomplete tail is deferred without advancing its bytes.
- Malformed complete line or non-object JSON halts at its byte offset; no skip-and-continue behavior.
- Byte offsets and per-line SHA-256 evidence.
- Deterministic batch ID from source identity, byte range, and ordered event hashes.
- Batch payload compatible with the current Admin route's account, events, and sourceQuarantined fields; relay metadata is additive.
- Strict acknowledgement predicate aligned to the existing route's flattened HTTP response.
- Fail-closed checkpoint transition: timeout, non-2xx, 207, partial acceptance, or malformed acknowledgement yields no new checkpoint.
- Deterministic retry identity: rebuilding the same source byte range produces the same batch ID and payload; a complete duplicate acknowledgement can safely advance the cursor.
- Existing consumed-prefix fingerprint is re-verified before a later batch can advance the cursor.
- Cursor transitions require exact continuity: the first batch starts at byte 0, and every later batch starts exactly at the previously acknowledged offset.
- In-flight source identity, framing mode, event-hash list, offsets, and deterministic batch ID are checked before checkpoint advancement.
- Checkpoint schema validation, consumed-prefix SHA-256 mutation detection, and atomic local checkpoint writer.

## Deliberate limitations

This is not an operational relay. It does not open files, discover Windows file IDs, compute a live consumed-prefix fingerprint, authenticate, issue HTTP requests, retry, watch, or schedule. The caller must not use the checkpoint writer until a complete acknowledgement has been verified.

The retry/recovery tests model an ambiguous transport outcome (server may have accepted, client did not receive a usable acknowledgement): the checkpoint remains unchanged and the exact same payload is rebuilt. A subsequent complete duplicate acknowledgement is accepted only when all response counters reconcile. This is synthetic behavior validation, not proof of the deployed server's idempotency under real network faults.

The current server route returns a flattened response (ok, sourceStatus, sourceReceived, sourceAccepted, sourceQuarantined, inserted, duplicates, conflicts). It does not currently echo a batch ID or source offsets. Therefore the client-side acknowledgement can only verify the exact response counters against the one in-flight batch; it cannot claim server-side batch-ID attestation.

## Synthetic validation

Run only with the repository's Python test environment:

    python -m unittest tests.reporting.test_v31_runner_jsonl_relay_core -v

No active Runner event path, credentials, or deployed Worker is referenced by these tests.
