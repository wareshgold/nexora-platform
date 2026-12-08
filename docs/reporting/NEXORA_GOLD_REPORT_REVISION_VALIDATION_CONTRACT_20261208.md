# Gold Report Revision Candidate Validation Contract

Date: 2026-12-08  
Status: SYNTHETIC RESEARCH ONLY — NO PUBLISHING, PERSISTENCE, OR LIVE SOURCE ACCESS

## Purpose

Define the independent gates between an approved rebuild request and a report revision that may be considered for publication. The validator checks evidence supplied by upstream source and reconciliation processes. It does not create attestations, re-run MT5 collection, reconcile deals, recalculate report metrics, or decide that a broker-side change is authoritative.

## Gate A — rebuild authorization

A candidate must be associated with:
- a prior report still marked `UNDER_REVIEW`, including its immutable ID and SHA-256 digest;
- a non-unchanged snapshot comparison, with both snapshot IDs and exact evidence digests;
- a reviewer approval bound to the exact reconciliation decision digest, prior report, and both snapshot digests.

This approval authorizes preparation only. It is not evidence that the source population is complete, timestamps are correctly interpreted, or positions are reconciled.

## Gate B — source and reconciliation attestations

All four upstream attestations are independently required:
1. `sourceAttestationVerified`;
2. `historySnapshotComplete`;
3. `historyTimeBasisVerified`;
4. `positionReconciliationComplete`.

Each is accompanied by a distinct attestor/reviewer identity, UTC attestation time, and SHA-256 evidence digest. The source scope must match exactly: server namespace, privacy-safe account fingerprint, symbol, query-scope ID, snapshot ID, and snapshot digest. An attestation for a different account, symbol, interval, or snapshot is rejected.

The validator only verifies that these explicit inputs exist and bind consistently. The meaning and evidential sufficiency of each attestation remain the responsibility of its separately governed upstream process.

## Gate C — immutable report candidate

The new candidate must:
- have a new report ID distinct from the prior report;
- be marked `UNPUBLISHED_CANDIDATE`;
- have a deterministic SHA-256 digest matching its complete content;
- retain the prior report ID/digest and current source snapshot ID/digest in its content;
- not set `supersedesReportId` before publication;
- include a report-model digest matching the supplied model;
- preserve the explicitly declared gross-profit basis `MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES`, currency, period label, and closed-position count.

The validator checks model structure and lineage; it does not recalculate profit or infer net account P/L. Commission, swap, and fees remain excluded from this gross basis.

A successful result is only `REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE`. It cannot publish or supersede the prior report.

## Gate D — separate publication eligibility

A second gate requires independently evidenced:
- publication/outbox integration tests;
- channel permission evidence;
- Telegram delivery-contract tests;
- verifier identity and UTC verification time.

The evidence must bind to the exact candidate ID and candidate validation digest. A successful result is only `ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION`. The function still returns `mayPublish: false`; actual publication requires a separate explicit authorization and a distinct execution path.

## Supersession boundary

A report becomes superseded only after durable evidence proves that its replacement was actually published and the supersession event is appended. Neither reviewer approval, candidate validation, nor publication eligibility is sufficient. Until then the prior report remains historically immutable and under review.

## Explicit non-goals

- No creation or signing of source attestations.
- No automatic acceptance of additions, removals, or changed MT5 payloads.
- No source completeness or timestamp inference.
- No recalculation of financial metrics.
- No D1 writes, Worker integration, Telegram send, or customer publication.
- No live MT5, Runner, HCC, or account data access.

All fixtures are synthetic and deterministic.
