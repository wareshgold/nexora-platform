# NEXORA Attempt Ledger — race and evidence-integrity audit

Date: 2026-12-06
Status: engineering audit in progress; isolated proposal only.

## Scope

Review the Attempt Ledger implementation from PR #6 for retry history, lease expiry, late-success reconciliation, duplicate reconciliation, post-acceptance evidence integrity, and guarded concurrent claims. This work does not call Telegram and does not deploy a Worker.

## Confirmed existing behavior

- A guarded delivery claim creates an attempt and its CLAIMED audit row through SQLite/D1 triggers.
- Claim creation and trigger-side attempt/audit insertion share the same SQL statement transaction.
- Definite rate-limit rejection can transition to FAILED_RETRYABLE; a later claim creates a new attempt number.
- Ambiguous outcomes and expired SENDING leases transition to UNKNOWN and are not automatically reclaimed.
- Late success requires the exact idempotency key, attempt ID, invocation ID, UNKNOWN state, and normalized response evidence.
- A Telegram message identity collision aborts the guarded update rather than partially accepting the delivery.
- The append-only audit table rejects UPDATE and DELETE.

## Finding: accepted attempt evidence was mutable

The original 0005 migration protected attempt identity fields and blocked audit-row mutation, but did not prevent direct UPDATE of normalized response evidence after an attempt had reached ACCEPTED. That left a gap between "immutable attempt ledger" and the actual database enforcement: an accepted attempt's response hash or Telegram identity could be rewritten without a state transition.

### Correction

Migration `0006_attempt_ledger_evidence_transition_guard.sql` adds database triggers that:
- Permit attempt evidence/reason/completion fields to change only alongside a permitted outcome transition.
- Require complete normalized Telegram response evidence before an attempt can become ACCEPTED.
- Require a completion timestamp for every terminal outcome.

Synthetic tests cover accepted-evidence rewrite rejection, incomplete acceptance rejection, retry attempt history, and duplicate late-success idempotency.

## CI and local validation

- Original PR #8 head: `1d38734de68337b8e1db931d2214d0ac2e94c185302050814cf507ebb035b455`.
- GitHub Actions runs #121–#123 passed on that original head.
- The D1 total_changes code correction passed runs #128 (push) and #129 (pull_request) on commit `4ea90726d81c48ac1f304f3c0044c032097941e0135bc15909d7599719d2ac8d`.
- PR #8 head `9ae0d936ecec5f8ec341dfc2f72da25050452c24f2376dd53615a80cbc5f8596` passed GitHub Actions run #130 (pull_request).
- PR #8 head `89b8825d65f8b9ab4cd61ab09f720a889f0b7f7f8b09bb190b48bf70498ed9ca` passed GitHub Actions run #131 (pull_request).
- The audit snapshot head `51ea0edfd37188bdcacc968ab74da00009b4825c0de5a8165be38e4ff627d99d` passed GitHub Actions run #132 (pull_request).
- Wrangler 4.171.0 local D1 migration/smoke validation includes migration 0006 and passed.
- The initial test-harness assertion failure caused by Node SQLite null-prototype rows was corrected; the failed run remains historical and is not represented as a passing run.

## Remote D1 staging validation

Target was verified before execution:
- Database: `nexora-attempt-ledger-staging-20261205`
- Database UUID: `4610ae8b-7ff9-41b4-94f1-0df339cf6a4f`
- Region: `WEUR`
- Wrangler: `4.171.0`
- Migrations 0001–0006 applied to this disposable staging database only.

Remote evidence-integrity probes:
- Valid normalized acceptance evidence persisted.
- Rewriting accepted evidence was rejected by trigger `signal_publication_attempt_evidence_requires_transition`.
- Acceptance without normalized response evidence was rejected by the database trigger.
- No production database, Worker deployment, or Telegram API was involved.

### Independent remote claim-race experiment — 2026-12-06

Two separate PowerShell background jobs launched two independent Wrangler CLI processes against the same Remote D1 delivery row at nearly the same time. Each process submitted the same guarded `RESERVED -> SENDING` conditional UPDATE, but with independent lease token, attempt ID, and invocation ID values.

Synthetic fixture:
- Delivery ID: `ci-race-delivery-e3b17f0b15db49b292e4642d7c0dc4a7`
- Signal ID: `ci-race-e3b17f0b15db49b292e4642d7c0dc4a7`
- Idempotency key: `ccccccccccccccccccccccccccccccccccccccccccccccccccce3b17f0b15db49b292e4642d7c0dc4a7`
- Initial state observed before the race: `RESERVED`, `attempts=0`, no attempt rows, no audit rows.

Results:
- Claim A: Wrangler exit 0, D1 `success=true`, `changes=3`, `changed_db=true`.
- Claim B: Wrangler exit 0, D1 `success=true`, `changes=0`, `changed_db=false`.
- Independent read-back: delivery `SENDING`, `attempts=1`.
- Attempt ledger count: exactly `1`; outcome `IN_FLIGHT`.
- Audit count: exactly `1`; event `CLAIMED`.
- Persisted current attempt ID: `6066062453dc4069bdfcf7973f14b175`.
- Persisted current invocation ID: `438cd0f984784c3199210d87cf7c6c04`.
- Read-back query exited 0; no write occurred during verification.

Interpretation:
- This is a real Remote D1 experiment using two independent client processes/requests, not the earlier same-connection in-memory SQLite `Promise.all` test.
- It demonstrates one-winner guarded claim behavior and exactly one trigger-created attempt/audit pair for this fixture at the database layer.
- Important qualification: this was a direct Wrangler SQL experiment, not an invocation of D1SignalOutboxRepository. It therefore did not validate the repository's interpretation of the D1 result metadata.
- It does not prove all Cloudflare D1 concurrency schedules, high-load behavior, or every transition's race behavior. The exact server-side overlap window is not instrumented; record this as a concurrent independent-request test, not a formal linearizability proof.
- The winning request is not attributed to A or B from the captured outputs; do not infer which one won.

## Critical finding: D1 total_changes includes trigger writes

The remote race output returned `meta.changes=3` for one successful guarded delivery update that also created one attempt and one audit row. Cloudflare's D1 API documentation defines `meta.changes` using SQLite `sqlite3_total_changes()`, which includes changes made by triggers:
- https://developers.cloudflare.com/api/resources/d1/
- https://developers.cloudflare.com/d1/best-practices/query-d1/

The original repository compared `result.meta?.changes === 1` (or `!== 1`) in claim, success, failure, UNKNOWN, quarantine, and reconciliation methods. With the actual trigger-backed D1 result, this could cause:
- a successful claim to be returned as `null`, leaving the caller believing it did not acquire the lease;
- successful status transitions to throw `signal_delivery_lease_lost`;
- late-success reconciliation to return `false` after the database had already accepted it;
- lease-expiry counts to include trigger writes rather than the number of delivery rows.

### Correction now in PR #8

The repository has been changed to use guarded `UPDATE ... RETURNING id` and D1 `.first()` for single-row state transitions. Bulk lease expiry uses `UPDATE ... RETURNING id` and `.all()`, returning the number of delivery rows rather than total trigger writes. This follows Cloudflare's documented conditional-update pattern:
https://developers.cloudflare.com/d1/best-practices/query-d1/

A regression test simulates D1 metadata including trigger-side writes and exercises claim, retry, SENT, UNKNOWN, quarantine, lease expiry, and late-success reconciliation. This correction is committed on the PR #8 branch; fresh CI is currently required on the updated head. It is not yet a production or live Worker validation.

## Remaining validation before merge

1. Review the design closure in PR #5 against the implemented PR #6/PR #8 behavior.
2. Run additional isolated Remote D1 probes for retry claim after definite rejection, lease expiry to UNKNOWN, exact late-success reconciliation, duplicate reconciliation, and concurrent reconciliation/transition attempts where safe.
3. Preserve exact outputs and target identity for each staging probe; never reuse production resources.
4. Confirm CI on the D1 total_changes regression fix and final updated PR head.
5. Add an isolated Remote D1 Worker-binding test that invokes the repository methods (not only direct Wrangler SQL) and confirms RETURNING behavior with the installed triggers.
5. Keep PRs #5, #6, and #8 as Draft until their dependencies and evidence are reviewed; no automatic merge.

## Safety boundary

- Staging D1 only; no production D1 database or configuration changes.
- No Worker deployment, Telegram API call, bot token access, signal publication, MT5 access, or production configuration change.
- No customer or real signal data; the fixture is synthetic.
- PR remains draft and must not be merged without explicit owner approval.
