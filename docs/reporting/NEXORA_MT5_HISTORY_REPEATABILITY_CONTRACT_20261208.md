# MT5 Repeated History Snapshot Comparison Contract

Date: 2026-12-08  
Status: SYNTHETIC RESEARCH ONLY — NOT A COMPLETENESS ATTESTATION OR COLLECTION AUTHORIZATION

## Purpose

Compare two independently captured, immutable read-only Collector exports for the same account/server, exact XAUUSD symbol, and exact reporting interval. The comparator detects observed population and payload differences. It does not infer why they occurred and does not prove that either snapshot contains every eligible source deal.

## Inputs and preconditions

Each snapshot must:
- pass `validateMt5CollectorSnapshot` without changing the raw export bytes;
- carry a distinct immutable `manifest.snapshotId`;
- carry a UTC capture instant in `manifest.snapshotCreatedAtUtc`;
- match exactly on account/server fingerprint and reporting scope;
- have a strictly later capture time for the current snapshot;
- preserve its exact raw export digest, row counts, query plan, and collector envelope.

The comparator rejects invalid snapshots, reused IDs, mismatched account/scope, missing or invalid capture times, and reversed/equal capture times.

## Comparison semantics

Rows are matched by the namespaced deal ticket within the already-equal account/server scope. A ticket appearing in more than one overlapping export is collapsed only when its full normalized payload is identical; structural validation already blocks conflicting duplicates.

The comparator reports:
- `UNCHANGED_OBSERVED_POPULATION`: same ticket set and same payloads;
- `ADDITIONS_OBSERVED`: current snapshot contains new ticket identities only;
- `REMOVALS_OBSERVED`: prior ticket identities are absent from current only;
- `PAYLOAD_CHANGES_OBSERVED`: existing ticket payloads changed only;
- `MIXED_CHANGES_OBSERVED`: more than one change class is present.

These are observations, not causal labels. Additions may reflect late history, a changed source population, or retrieval variance. Removals and payload changes may reflect broker corrections, source revision, or query variance. The comparator does not choose among these explanations.

## Immutable evidence

Each output binds the two snapshot IDs, capture times, and a deterministic SHA-256 digest over the sorted export-name/digest pairs. It reports counts only, not raw tickets or account identifiers. The source exports and their original manifests remain unchanged.

## Safety and non-promotion

Every result has:
- `historySnapshotComplete: false`;
- `timestampBasisVerified: false`;
- blocker `REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS`.

Even identical repeated retrievals cannot establish that the API did not consistently omit the same records. The comparator does not establish a safe re-collection interval, a stabilization window, an API row limit, pagination, returned timestamp basis, or a completeness threshold.

All tests use synthetic Collector envelopes. No live MT5 terminal, Runner, local history file, D1 remote, Worker, Outbox, Telegram, or production setting is accessed or changed.

## Exit criteria for any later empirical work

A separately authorized, non-disruptive collection plan would need exact terminal build, package version, collector source hash, account/server fingerprint, symbol, query bounds, retrieval instants, raw export digests, and independently reviewed population and timestamp evidence. This contract does not authorize that collection.
