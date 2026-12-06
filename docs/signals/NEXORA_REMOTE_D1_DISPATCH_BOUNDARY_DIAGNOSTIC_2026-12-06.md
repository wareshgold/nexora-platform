# NEXORA Remote D1 Worker Dispatch-Boundary Diagnostic

Date: 2026-12-06

## Why this follow-up exists

The read-only health probe returned HTTP 503 after approximately 21.5 seconds, but its captured response body was empty and Wrangler stderr was empty. The health handler already catches a rejected `env.DB.prepare("SELECT 1 AS binding_ok").first()` and returns a bounded JSON diagnostic. Therefore the empty body does not establish that D1 itself rejected the query.

The next diagnostic must distinguish two different boundaries:

1. **Worker dispatch reached:** the Worker fetch handler started, authenticated the request, and either returned the health handler's JSON response or threw.
2. **Worker dispatch not reached:** the local Wrangler/Miniflare request path failed before the Worker fetch handler could execute.

## Instrumentation

`src/diagnostics/attempt-ledger-remote-d1-dispatch-probe-worker.mjs` is a test-only wrapper around the existing health Worker. It emits a unique stdout marker at fetch entry and return/throw. It never logs request headers, bearer tokens, or environment values. For the health route only, it records a bounded response-body copy in the local Wrangler log.

The new PowerShell probe uses .NET `HttpClient` rather than PowerShell 5.1 `Invoke-WebRequest` exception handling. It reads response content for both successful and non-success HTTP statuses, records a small allowlist of response headers, and reports whether the dispatch marker appeared in stdout/stderr. Generated local bearer tokens are redacted from captured logs.

## Safety contract

- Target is only the already-migrated isolated D1 database `nexora-ledger-wb-20261206`, UUID `71767c9a-5433-4b17-8f6d-23fe7b585547`.
- One authenticated GET request to `/__test/attempt-ledger/health`.
- The Worker health route executes only `SELECT 1`.
- No migration, repository method, insert/update/delete, Telegram request, deployment, production configuration change, or MT5 access.
- The script refuses to start if port 8792 is already listening; it does not kill an unrelated process.
- Temporary Wrangler config and local Worker process are removed/stopped in `finally`.
- Evidence is written locally with SHA256 and copied to clipboard.

## Interpretation matrix

| Evidence | Interpretation |
|---|---|
| Marker seen + HTTP 200 + `ready=true` | Worker dispatch and remote D1 health query both succeeded |
| Marker seen + HTTP 503 + JSON `remote_d1_binding_probe_failed` | Worker ran; inspect bounded D1 error name/message |
| Marker seen + HTTP 503 + `remote_d1_binding_missing` | Worker ran but expected D1 binding shape was unavailable |
| Marker not seen + HTTP 503/empty body | Failure is before Worker fetch dispatch or before stdout capture; not proof of a D1 SQL failure |
| Marker seen + `worker_fetch_throw` | Worker dispatch occurred; inspect bounded thrown error |
| No HTTP response + marker absent | Local request path/Miniflare startup or transport failed before Worker dispatch |

## Run

Create a separate worktree so the existing diagnostic worktree and its untracked evidence/config files remain untouched. Then invoke the script in a child PowerShell process; this avoids changing machine-wide execution policy:

```powershell
$Repo = 'F:\NEXORA\nexora-platform'
$Branch = 'diagnostic/remote-d1-worker-dispatch-boundary-20261206'
$Worktree = 'F:\NEXORA\nexora-platform-d1-dispatch-probe-20261206'
git -C $Repo fetch origin $Branch
if ($LASTEXITCODE -ne 0) { throw 'Git fetch failed.' }
git -C $Repo worktree add $Worktree "origin/$Branch"
if ($LASTEXITCODE -ne 0) { throw 'Git worktree add failed.' }
$Script = Join-Path $Worktree 'scripts\probe_attempt_ledger_remote_d1_dispatch_boundary_readonly.ps1'
$DatabaseId = '71767c9a-5433-4b17-8f6d-23fe7b585547'
& "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $Script -NewDatabaseId $DatabaseId
```

This runbook is diagnostic only. Do not invoke the repository `/run` endpoint or the migration runner as part of this test.
