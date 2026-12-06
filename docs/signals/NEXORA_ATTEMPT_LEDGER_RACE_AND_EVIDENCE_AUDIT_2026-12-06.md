# NEXORA Attempt Ledger — race and evidence-integrity audit

Date: 2026-12-06
Status: engineering audit in progress; isolated proposal only.

## Scope

Review the Attempt Ledger implementation from PR #6 for retry history, lease expiry, late-success reconciliation, duplicate reconciliation, and post-acceptance evidence integrity. This work does not call Telegram and does not deploy a Worker.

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

### Proposed correction

Migration `0006_attempt_ledger_evidence_transition_guard.sql` adds database triggers that:
- Permit attempt evidence/reason/completion fields to change only alongside a permitted outcome transition.
- Require complete normalized Telegram response evidence before an attempt can become ACCEPTED.
- Require a completion timestamp for every terminal outcome.

Synthetic tests cover accepted-evidence rewrite rejection, incomplete acceptance rejection, retry attempt history, and duplicate late-success idempotency.

## Concurrency evidence limitation

The existing two-worker `Promise.all` test shares one synchronous in-memory SQLite connection. It checks the guarded conditional UPDATE and single-winner result, but it is not a true independent-connection race and does not establish Cloudflare D1 concurrent-request behavior.

The Remote D1 smoke fixture previously validated sequential state transitions and late-success reconciliation. It did not issue concurrent remote requests. A separate remote concurrency experiment remains outstanding and must be designed to avoid introducing a Worker deployment or Telegram side effects.

## CI iteration note

The first CI run executed the new tests and caught a test-harness assertion issue: Node's SQLite rows use null-prototype objects. The retry-history assertion now normalizes selected fields before deep comparison. The corrected commit requires a fresh complete CI run; the first run is recorded as failed, not passed.

## Required validation before merge

1. GitHub Actions full security/signal suite passes on this branch.
2. Wrangler local D1 migration and smoke tests include migration 0006.
3. Apply only migration 0006 to the already-created disposable staging D1 after confirming exact target identity; do not recreate or target production.
4. Run remote synthetic checks for evidence rewrite rejection and accepted-evidence completeness.
5. Keep true concurrent Remote D1 behavior explicitly unproven until an isolated, reproducible concurrent-request test is run.

## Safety boundary

- No production D1 database or configuration changes.
- No Worker deployment, Telegram API call, bot token access, signal publication, or MT5 access.
- PR remains draft and must not be merged without explicit approval.
