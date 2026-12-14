# NEXORA Publication Approval Evidence — Research Contract

**Status:** isolated research change; no human approval route/UI or delivery route is enabled by this change.  
**Parent:** PR #26, durable publication authorization ledger.  
**Scope:** retain the actual approval evidence alongside its digest.

## Problem closed

The authorization ledger previously retained only `approval_evidence_sha256`. A digest can detect a later mismatch, but cannot reconstruct or inspect the underlying operator confirmation. This change adds `approval_evidence_json` to the authorization record and verifies the digest in the repository before insertion.

## Evidence requirements for the future Admin endpoint

The future endpoint must construct the evidence server-side from:
- authenticated Admin principal ID supplied by the existing Access/session middleware;
- exact delivery ID and idempotency key;
- source system, source version, source event ID;
- exact destination key;
- immutable payload SHA-256 and the exact content shown in the confirmation screen;
- explicit confirmation action/phrase;
- operator reason;
- server-generated approval timestamp and explicit expiry.

The client must not be allowed to supply the actor principal ID, payload digest, destination snapshot, or evidence digest as authoritative values. The endpoint must reload the candidate from D1, compare the submitted candidate version/digest, and compute canonical JSON and SHA-256 server-side.

## Persistence guarantees

- Migration `0011_publication_approval_evidence.sql` adds JSON-valid evidence storage.
- The repository requires canonical JSON and independently recomputes SHA-256 before writing.
- A database trigger prevents later modification of the retained evidence.
- Existing authorization audit rows continue to store the digest as a compact integrity reference.
- The evidence record is bound to the same exact Outbox delivery and fields already enforced by migration 0010.

## Not implemented here

This is a persistence prerequisite, not the operator workflow. No preview/approval endpoint, UI, delivery invocation, Worker opt-in, Telegram send, remote D1 migration, or deployment is included. Do not expose `createAuthorization` directly as a generic endpoint. The next isolated step is the authenticated preview + explicit confirmation endpoint, using the existing owner-only Admin middleware and CSRF/session protections.
