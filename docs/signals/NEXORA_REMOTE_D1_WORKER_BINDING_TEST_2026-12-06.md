# NEXORA Remote D1 Worker-Binding Repository Test

Status: isolated test harness; **not deployed**.

## Purpose

Run the actual `D1SignalOutboxRepository` methods from a locally executing Worker while its `DB` binding connects to the dedicated Remote D1 staging database. This closes the gap between SQLite/Miniflare unit tests and direct Wrangler SQL probes.

Cloudflare supports this mode by setting `remote = true` on the D1 binding: Worker code remains local while binding calls are proxied to the remote database. See:
- https://developers.cloudflare.com/workers/local-development/
- https://developers.cloudflare.com/workers/local-development/bindings-per-env/

## Safety boundary

- The existing `nexora-attempt-ledger-staging-20261205` database contains a previously claimed synthetic fixture. The repository lease-expiry method is global, so this test must not use that database.
- The runner creates a fresh isolated database named `nexora-attempt-ledger-worker-binding-20261206` only after the operator types `CREATE`.
- It applies repository migrations 0001–0006 only after the operator types `APPLY`.
- The runner checks the new database name and UUID before starting and creates a temporary local Wrangler config with `remote = true`, a random one-run bearer token, and the test-only Worker entrypoint.
- The Worker refuses to operate unless `ATTEMPT_LEDGER_TEST_MODE=enabled` and the exact bearer token are present.
- Wrangler binds the local Worker to `127.0.0.1`; this script does not deploy a Worker.
- The Worker calls repository methods only. It never calls Telegram or publishes a message.
- Synthetic rows are append-only evidence and are intentionally retained in staging. No cleanup or delete is attempted.
- The lease-expiry method sweeps all expired SENDING rows. Before any writes, the Worker refuses to run if a pre-existing SENDING lease is due to expire within the test window. This prevents the test sweep from changing an unrelated fixture.
- Do not point this harness at production or another D1 database.

## Covered repository behavior

1. Claim a synthetic delivery.
2. Record a definite Telegram rate-limit rejection.
3. Retry after the configured delay and create attempt 2 without rewriting attempt 1.
4. Verify migration 0006 rejects post-acceptance response-evidence rewriting and preserves the original evidence.
5. Run two concurrent `claimDelivery` calls through the Worker binding and verify exactly one lease, attempt, and CLAIMED audit.
6. Transition the concurrency fixture to UNKNOWN so it cannot be reclaimed.
7. Claim a second synthetic delivery and advance the injected repository clock beyond its lease.
8. Invoke `expireSendingLeasesToUnknown` through the real repository and verify the delivery and exact attempt become UNKNOWN.
9. Verify UNKNOWN cannot be claimed again.
10. Verify a wrong invocation cannot reconcile the delivery.
11. Reconcile late success for the exact attempt and invocation.
12. Repeat reconciliation and verify it returns false and writes no duplicate acceptance audit.

The Telegram identifiers and response hashes in this test are synthetic fixtures, not real Telegram evidence.

## Run on Windows PowerShell 5.1

From the repository root, after checking out this branch, execute:

```powershell
$ExpectedDatabaseId = "REPLACE_WITH_THE_STAGING_DATABASE_UUID"
.\scripts\run_attempt_ledger_remote_d1_binding_test.ps1 -ExpectedDatabaseId $ExpectedDatabaseId
```

The expected UUID must match the value in the existing local-only file `wrangler.d1-attempt-ledger-remote-test.toml`. The script rejects a different database name or UUID, verifies `wrangler d1 info`, starts a local Worker with a remote D1 binding, calls the authenticated health endpoint, runs the repository checks, stops the local Worker, and removes its temporary config.

Evidence JSON and Wrangler stdout/stderr logs are written under `artifacts/remote-d1-worker-binding/`. The concise result and SHA256 are copied to the clipboard.

## Interpretation

A PASS establishes that the listed repository methods executed through a local Worker and a real remote D1 binding against this isolated staging database. It does not establish production readiness, deployed Worker behavior, Telegram API delivery, formal linearizability, or high-load stability.
