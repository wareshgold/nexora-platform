# MT5 Report Reconciliation and Immutable Revision Policy

Date: 2026-12-08  
Status: SYNTHETIC RESEARCH ONLY — NO PERSISTENCE, PUBLICATION, OR SOURCE ATTESTATION

## Purpose

Define what the reporting layer may do after two immutable MT5 history snapshots produce an observed difference. The policy preserves every previously published report and source artifact. It does not decide whether a broker-side change is valid, complete, or economically authoritative.

## Decision rules

| Snapshot comparison | Decision | Prior published report |
|---|---|---|
| `UNCHANGED_OBSERVED_POPULATION` | `NO_CHANGE_OBSERVED`; no new report revision | Remains `CURRENT_AT_PUBLICATION` |
| `ADDITIONS_OBSERVED` | `REVIEW_REQUIRED` | New append-only review event; status becomes `UNDER_REVIEW` |
| `REMOVALS_OBSERVED` | `REVIEW_REQUIRED` | New append-only review event; status becomes `UNDER_REVIEW` |
| `PAYLOAD_CHANGES_OBSERVED` | `REVIEW_REQUIRED` | New append-only review event; status becomes `UNDER_REVIEW` |
| `MIXED_CHANGES_OBSERVED` | `REVIEW_REQUIRED` | New append-only review event; status becomes `UNDER_REVIEW` |

An unchanged comparison does not prove that the same omitted source rows were not omitted twice. An addition is not automatically late history. A removal or changed payload is not automatically a broker correction. The reason remains unresolved until independently reviewed.

## Human approval boundary

A rebuild candidate may be prepared only when an explicit reviewer attestation is supplied and exactly binds:
- the prior report ID and SHA-256 digest;
- both snapshot IDs and their SHA-256 evidence digests;
- the deterministic reconciliation decision digest;
- reviewer identity, review time, and a non-empty reason.

The policy validates the supplied attestation; it does not create, sign, or infer one. Approval permits only creation of a new unpublished candidate. It does not approve publication, establish source completeness, verify timestamp basis, or supersede the prior report.

## Report lineage and supersession

- A published report is immutable: its content, ID, digest, and original publication evidence are never rewritten.
- When a change is detected, append a `REPORT_MARKED_UNDER_REVIEW` event. The original report remains historically published and is not yet superseded.
- If review permits rebuild, create a new report candidate with a new ID and digest. Keep a lineage reference to the prior report, but do not claim supersession.
- Only after the new report passes its own validation and has independently recorded publication evidence may a later event `REPORT_SUPERSEDED` link the old report to the newly published report.
- A failed, abandoned, or unpublished candidate never supersedes anything.

## Append-only evidence events

The synthetic in-memory ledger links each event by sequence number, previous-event digest, and deterministic SHA-256 event digest. Duplicate event IDs, reversed event times, broken sequence links, or modified prior events are rejected. The helper does not persist data and is not a production ledger implementation.

Suggested event types:
- `REPORT_MARKED_UNDER_REVIEW`
- `REPORT_REBUILD_AUTHORIZED`
- `REPORT_REVISION_CANDIDATE_CREATED`
- `REPORT_REVISION_VALIDATED`
- `REPORT_REVISION_PUBLISHED`
- `REPORT_SUPERSEDED`
- `REPORT_REVIEW_CLOSED_NO_CHANGE`

Each event must bind exact report and source evidence digests. Event types are descriptive only; this implementation does not execute publication or supersession transitions.

## Explicit non-goals and blockers

This policy does not:
- modify or delete prior reports or source exports;
- automatically accept added, missing, or changed MT5 rows as truth;
- infer commission, swap, fee, timestamp, or deal-completeness semantics;
- promote `historySnapshotComplete` or `timestampBasisVerified`;
- generate owner approval, source attestation, or broker correction evidence;
- create a report candidate from live MT5 data;
- write D1, call a Worker, send Telegram messages, or publish customer-facing content.

All tests use synthetic fixtures. No live MT5 terminal, Runner, local history file, HCC file, remote D1, Worker, Outbox, Telegram, or production setting is accessed or changed.
