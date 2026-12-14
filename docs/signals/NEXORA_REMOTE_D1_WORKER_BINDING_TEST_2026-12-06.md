# NEXORA Remote D1 Worker-Binding Repository Test

Status: isolated test harness; **not deployed**.

## Purpose

Run the actual `D1SignalOutboxRepository` methods from a locally executing Worker while its `DB` binding connects to the dedicated Remote D1 staging database. This closes the gap between SQLite/Miniflare unit tests and direct Wrangler SQL probes.

Cloudflare supports this mode by setting `remote = true` on the D1 binding: Worker code remains local while binding calls are proxied to the remote database. See:
- https://developers.cloudflare.com/workers/local-development/
- https://developers.cloudflare.com/workers/local-development/bindings-per-env/

## Safety boundary

- The existing `nexora-attempt-ledger-staging-20261205` database contains a previously claimed synthetic fixture. The repository lease-expiry method is global, so this test must not use that database.
- Create a fresh isolated database named `nexora-ledger-wb-20261206` separately. The runner does not create or delete Cloudflare resources.
- The runner requires the new database UUID as an explicit parameter and checks both the exact database name and UUID before applying migrations.
- It applies repository migrations 0001–0006 only after the operator types `APPLY`.
- The runner creates a temporary local Wrangler config with `remote = true`, a random one-run bearer token, and the test-only Worker entrypoint.
- The Worker refuses to operate unless `ATTEMPT_LEDGER_TEST_MODE=enabled` and the exact bearer token are present.
- Wrangler binds the local Worker to `127.0.0.1`; this script does not deploy a Worker.
- The Worker calls repository methods only. It never calls Telegram or publishes a message.
- Synthetic rows are append-only evidence and are intentionally retained in the new staging database. No cleanup or delete is attempted.
- The lease-expiry method sweeps all expired SENDING rows. Before any writes, the Worker refuses to run if a pre-existing SENDING lease is due to expire within the test window.
- Do not point this harness at production or the previous staging database.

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

First create the new D1 database. When Wrangler asks whether to add the binding to a Wrangler config, answer **No**; the runner creates a separate temporary config and must not edit the existing config.

```powershell
& C:\NodeJS\npx.cmd --yes wrangler@4.171.0 d1 create nexora-ledger-wb-20261206
```

Copy the `database_id` returned by Wrangler, then from the repository root run:

```powershell
$NewDatabaseId = "PASTE_THE_NEW_DATABASE_UUID"
.\scripts\run_attempt_ledger_remote_d1_binding_test.ps1 -NewDatabaseId $NewDatabaseId
```

The runner verifies the new database UUID with `wrangler d1 info`, asks for `APPLY` before applying migrations 0001–0006, starts a local Worker with a remote D1 binding, calls the authenticated health endpoint, runs the repository checks, stops the local Worker, and removes its temporary config. It does not migrate or run repository methods against the previous staging database.

Evidence JSON and Wrangler stdout/stderr logs are written under `artifacts/remote-d1-worker-binding/`. The concise result and SHA256 are copied to the clipboard.

## Interpretation

A PASS establishes that the listed repository methods executed through a local Worker and a real remote D1 binding against this isolated staging database. It does not establish production readiness, deployed Worker behavior, Telegram API delivery, formal linearizability, or high-load stability.


## Read-only remote-binding diagnosis

If direct `wrangler d1 execute --remote` succeeds but the local Worker's authenticated `/health` route returns 503, use the separate one-shot probe:

```powershell
& "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File ".\\scripts\\probe_attempt_ledger_remote_d1_binding_readonly.ps1" -NewDatabaseId "71767c9a-5433-4b17-8f6d-23fe7b585547"
```

This probe does not apply migrations or call repository methods. It performs only the Worker's `SELECT 1` health query, captures the bounded error diagnostic and logs, writes local SHA256 evidence, and copies the result to the clipboard. It is intended for the already-migrated isolated database and must not be pointed at production.

The probe uses the repository's existing `wrangler.d1-attempt-ledger-ci.toml` as its configuration template. It does not use or contact the old staging database.
