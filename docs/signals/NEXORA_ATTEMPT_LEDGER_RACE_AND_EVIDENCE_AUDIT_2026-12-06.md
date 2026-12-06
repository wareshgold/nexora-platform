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

- PR #8 head: `1d38734de68337b8e1db931d2214d0ac2e94c185302050814cf507ebb035b455`.
- GitHub Actions run #123 (pull_request), #122 (pull_request), and #121 (push) completed successfully on that exact head; run #123 is the latest PR validation.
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
- Rewriting accepted evidence was rejected by trigger `attempt_publication_evidence_requires_transition` (see exact trigger name in migration 0006: `signal_publication_attempt_evidence_requires_transition`).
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
- It demonstrates one-winner guarded claim behavior and exactly one trigger-created attempt/audit pair for this fixture.
- It does not prove all Cloudflare D1 concurrency schedules, high-load behavior, or every transition's race behavior. The exact server-side overlap window is not instrumented; record this as a concurrent independent-request test, not a formal linearizability proof.
- The winning request is not attributed to A or B from the captured outputs; do not infer which one won.

## Remaining validation before merge

1. Review the design closure in PR #5 against the implemented PR #6/PR #8 behavior.
2. Run additional isolated Remote D1 probes for retry claim after definite rejection, lease expiry to UNKNOWN, exact late-success reconciliation, duplicate reconciliation, and concurrent reconciliation/transition attempts where safe.
3. Preserve exact outputs and target identity for each staging probe; never reuse production resources.
4. Review the complete PR diff and confirm all CI checks on the final updated head.
5. Keep PRs #5, #6, and #8 as Draft until their dependencies and evidence are reviewed; no automatic merge.

## Safety boundary

- Staging D1 only; no production D1 database or configuration changes.
- No Worker deployment, Telegram API call, bot token access, signal publication, MT5 access, or production configuration change.
- No customer or real signal data; the fixture is synthetic.
- PR remains draft and must not be merged without explicit owner approval.
