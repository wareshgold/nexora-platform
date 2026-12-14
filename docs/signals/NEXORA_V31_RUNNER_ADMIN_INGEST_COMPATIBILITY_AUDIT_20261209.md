# V3.1 Runner → NEXORA Admin Ingest Compatibility Audit

**Date:** 2026-12-09  
**Status:** Research finding / integration blocker. No Worker, D1, Runner, MT5, or Telegram changes.

## 1. Evidence scope

The operator supplied a read-only aligned-tail framing audit of the active event file:
- 176 complete newline-terminated JSON objects
- 176 valid JSON objects
- 0 invalid records
- sample began mid-record, so this confirms JSONL framing for the aligned complete tail sample only; it does not attest the entire file.

The same 176-record sample reported these event types and counts:

| Event type | Sample count | Current adapter |
|---|---:|---|
| CANDIDATE | 7 | Unsupported / quarantine |
| EXECUTION_BLOCKED | 2 | Unsupported / quarantine |
| MT5_DEAL_HISTORY_QUERY_FAILED | 3 | Supported |
| ORDER_ATTEMPT | 7 | Unsupported / quarantine |
| ORDER_RESULT | 7 | Unsupported / quarantine |
| PENDING_ORDER_LIFECYCLE | 11 | Supported |
| PENDING_ORDER_TTL_SKIPPED | 2 | Unsupported / quarantine |
| POSITION_LIFECYCLE | 10 | Supported |
| SESSION_GATE | 7 | Unsupported / quarantine |
| TELEGRAM_DEAL_LIFECYCLE | 11 | Supported |
| TELEGRAM_DEAL_NOTIFICATION_DELIVERED | 1 | Unsupported / quarantine |
| TELEGRAM_SIGNAL | 6 | Unsupported / quarantine |
| TELEGRAM_SIGNAL_RETRY | 82 | Unsupported / quarantine |
| TRAIL_DEFERRED | 14 | Supported |
| TRAIL_UPDATE | 6 | Supported |
| **Total** | **176** | **55 supported / 121 unsupported** |

The current adapter allowlist is defined in `src/reporting/runner-lifecycle-event-adapter.mjs`. It includes seven names; PENDING_ORDER_EXPIRED was not present in this sample. Six allowlisted types occurred in the sample, totaling 55 records. Nine types in the sample are not allowlisted, totaling 121 records.

## 2. Confirmed incompatibility

The current ingestion path behaves as follows:

1. The adapter accepts allowlisted event types and places unsupported types in its in-memory `quarantined` list.
2. The ingestion service sets batch status to PARTIAL or QUARANTINED whenever any adapter or source quarantine exists.
3. The D1 repository persists accepted lifecycle events and conflict evidence, but migration 0008 defines no durable source-quarantine table.
4. The Admin route returns HTTP 207 and `ok:false` for partial ingestion; its success response is HTTP 200 only when persistence is complete.
5. The relay checkpoint predicate correctly refuses HTTP 207, `ok:false`, non-zero quarantine, or counter mismatch.

Consequently, sending the raw 176-record sample through the current adapter cannot produce a complete acknowledgement. The relay will not advance its checkpoint if unsupported records are included. Silently filtering them client-side would be data loss and is prohibited.

## 3. Evidence-preservation distinction

The existing lifecycle evidence repository stores a stable JSON serialization of the parsed `rawEvent` object. This preserves parsed JSON fields but does not preserve the original source line bytes, whitespace, key order, or exact newline bytes.

For a byte-offset relay, exact source-record evidence and semantic lifecycle projections are separate concerns. The project must not describe normalized JSON as byte-identical source evidence.

## 4. Required design before operational relay

A future design review should decide, without assuming that unsupported events are semantically valid:

- Add an append-only source-record/quarantine evidence store, scoped by source identity and account namespace, retaining exact raw record bytes (or a lossless encoding), byte start/end offsets, event type when safely parsed, reason code, and SHA-256.
- Persist accepted lifecycle projections and unsupported/quarantined source records as two distinct evidence classes.
- Define server acknowledgement counters that reconcile every complete source record into exactly one durable outcome: accepted evidence, exact duplicate evidence, or durable quarantine; any conflict, missing record, or unpersisted quarantine must fail the batch.
- Make duplicate quarantine submissions idempotent using a stable source identity + byte range + raw-record hash key.
- Ensure the server response proves total received records and durable accepted/quarantined outcomes; the current response counters do not prove this.
- Keep malformed complete JSONL lines fail-closed. An incomplete final tail remains deferred and does not enter a batch.
- Keep unknown event types quarantined, not interpreted as lifecycle facts. No new event type becomes supported without source-aligned review and synthetic fixtures.

These are design requirements for review, not approved canonical behavior. Do not create or apply a production migration, enable the route, or send live data as part of this audit.

## 5. Current decision

**Operational relay implementation is blocked pending a source-record quarantine and acknowledgement contract.** The synthetic parser/checkpoint primitives remain useful, but must not be connected to the current Admin route as-is.

No active Runner event file was read by CI or this repository change. The event counts above come only from the operator-supplied read-only audit output.
