# NEXORA Attempt Ledger — isolated remote D1 verification runbook

Status: prepared; **not executed**. This runbook is for a disposable Cloudflare D1 database only.

## Safety boundary

- Do not use the production database name, database ID, binding, Worker, or production Wrangler config.
- Create a new empty D1 database named `nexora-attempt-ledger-staging-20261205`.
- Never point this runbook at an existing database. The migration sequence includes the repository's base schema and is intended for a fresh database.
- Do not deploy a Worker. No Telegram token, Telegram API call, signal publication, or MT5 access is required.
- Do not run `wrangler d1 delete` as part of this test.
- Stop if the returned database name or ID does not match the dedicated test resource.

## 1. Authenticate and create a dedicated database

From the repository root, use a Cloudflare account authorized to create D1 resources:

```powershell
npx wrangler@4.171.0 login
npx wrangler@4.171.0 d1 create nexora-attempt-ledger-staging-20261205 --binding DB
```

Record the exact database UUID returned by Wrangler. Do not paste API tokens or credentials into GitHub, chat, source files, or command history.

## 2. Create a separate remote-test config

Create `wrangler.d1-attempt-ledger-remote-test.toml` locally (do not commit the real database ID):

```toml
name = "nexora-attempt-ledger-remote-validation"
main = "src/diagnostics/telegram-access-worker.mjs"
compatibility_date = "2026-12-05"

[[d1_databases]]
binding = "DB"
database_name = "nexora-attempt-ledger-staging-20261205"
database_id = "REPLACE_WITH_THE_NEW_TEST_DATABASE_UUID"
migrations_dir = "db/migrations"
```

Replace the placeholder with the UUID returned in step 1. Keep this config separate from production and from `wrangler.d1-attempt-ledger-ci.toml`. Add it to local Git excludes if needed; never commit a real account resource identifier.

## 3. Verify target identity before applying migrations

```powershell
npx wrangler@4.171.0 d1 info nexora-attempt-ledger-staging-20261205
npx wrangler@4.171.0 d1 migrations list nexora-attempt-ledger-staging-20261205 --remote --config wrangler.d1-attempt-ledger-remote-test.toml
```

Confirm the returned database UUID exactly matches the new test database and that it is empty / has no repository migrations applied. If either check is unclear, stop.

## 4. Apply migrations to the disposable remote D1

```powershell
npx wrangler@4.171.0 d1 migrations apply nexora-attempt-ledger-staging-20261205 --remote --config wrangler.d1-attempt-ledger-remote-test.toml
```

This changes only the dedicated test database. Confirm the Wrangler prompt only after verifying the exact database name and UUID. Then check:

```powershell
npx wrangler@4.171.0 d1 migrations list nexora-attempt-ledger-staging-20261205 --remote --config wrangler.d1-attempt-ledger-remote-test.toml
```

## 5. Run the synthetic remote-D1 runtime fixture

The fixture inserts synthetic rows with CI-only identifiers and validates claim, normal acceptance, transition to UNKNOWN, and exact late-success reconciliation. It does not call Telegram.

```powershell
npx wrangler@4.171.0 d1 execute nexora-attempt-ledger-staging-20261205 --remote --config wrangler.d1-attempt-ledger-remote-test.toml --file tests/fixtures/signals/d1-attempt-ledger-local-smoke.sql
```

Expected: command succeeds. The SQL fixture uses CHECK-backed assertions; any failed assertion aborts the command.

## 6. Verify audit immutability

This command is expected to fail with `attempt_audit_append_only`. A successful UPDATE is a test failure.

```powershell
$ErrorActionPreference = "Stop"
$out = & npx wrangler@4.171.0 d1 execute nexora-attempt-ledger-staging-20261205 --remote --config wrangler.d1-attempt-ledger-remote-test.toml --file tests/fixtures/signals/d1-attempt-ledger-audit-tamper-reject.sql 2>&1
$code = $LASTEXITCODE
$out | ForEach-Object { "$_" }
if ($code -eq 0 -or (($out -join "`n") -notmatch "attempt_audit_append_only")) {
  throw "FAIL: expected audit tamper rejection was not observed."
}
"PASS: remote D1 audit immutability trigger rejected UPDATE."
```

## 7. Capture evidence

Save, outside the repository if it contains account identifiers:
- Wrangler version.
- Dedicated test database name and UUID (UUID may be redacted in shared reports).
- Migration list output.
- Smoke fixture success output.
- Expected tamper rejection output.
- UTC timestamp and operator identity.

Do not report a remote-D1 pass until all steps above have actually run against the dedicated remote test database.

## Current state

Only the local Wrangler/Miniflare D1 validation is complete. This remote runbook is prepared but not executed because this session has no authenticated Cloudflare D1 account connection. No remote D1 database has been created or modified.
