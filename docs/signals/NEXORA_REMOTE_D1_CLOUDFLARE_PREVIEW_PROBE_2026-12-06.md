# NEXORA Remote D1 Cloudflare Preview Probe — 2026-12-06

## Purpose

Compare the failing path (local Worker + remote D1 binding) with a fully remote Worker execution using Wrangler's wrangler dev --remote mode. This is a diagnostic comparison, not a production deployment or a readiness check.

Cloudflare documents that wrangler dev --remote uploads Worker code to a temporary preview environment and executes it on Cloudflare infrastructure; bindings connect to remote resources in this mode. This differs from ordinary wrangler dev with remote = true, where Worker code still executes locally under Miniflare.

Official references:
- https://developers.cloudflare.com/workers/local-development/
- https://developers.cloudflare.com/workers/wrangler/commands/workers/

## Exact scope

- Database: nexora-ledger-wb-20261206
- Database UUID: 71767c9a-5433-4b17-8f6d-23fe7b585547
- Worker entry: src/diagnostics/attempt-ledger-remote-d1-dispatch-probe-worker.mjs
- Wrangler: pinned to 4.171.0
- Worker name: unique random name for each run (nexora-d1-preview-probe-*)
- Execution: Cloudflare temporary remote development preview
- Request: one authenticated GET /__test/attempt-ledger/health
- SQL: SELECT 1 AS binding_ok only, through the existing health handler's .first()

## Explicitly excluded

- No POST /run
- No repository methods
- No migrations; the generated temporary config removes migrations_dir
- No INSERT, UPDATE, DELETE, DDL, or synthetic fixtures
- No Telegram API calls or messages
- No wrangler deploy, production Worker name, routes, custom domains, or triggers
- No changes to canonical NEXORA configuration
- No production database target

The script validates that its source config is the known CI-only template, rewrites it to the exact isolated database UUID, generates a unique Worker name and ephemeral bearer token, verifies the database UUID with wrangler d1 info, then starts wrangler dev --remote. It refuses to proceed if the source config contains extra binding sections, routes/triggers, a non-placeholder database UUID, or if the local proxy port is already occupied.

The Worker is uploaded to a temporary preview environment because that is intrinsic to wrangler dev --remote. This is not a production deployment. Standard Cloudflare D1 usage charges may apply.

## Operator execution

From a clean worktree on branch diagnostic/remote-d1-cloudflare-preview-20261206, run:

    $ErrorActionPreference = 'Stop'
    $Repo = 'F:\NEXORA\nexora-platform'
    $Branch = 'diagnostic/remote-d1-cloudflare-preview-20261206'
    $Worktree = 'F:\NEXORA\nexora-platform-d1-cloudflare-preview-20261206'
    $DatabaseId = '71767c9a-5433-4b17-8f6d-23fe7b585547'

    if (Test-Path -LiteralPath $Worktree) {
        throw "STOP: Worktree already exists. Inspect it; do not overwrite."
    }

    $RefSpec = '+refs/heads/' + $Branch + ':refs/remotes/origin/' + $Branch
    git -C $Repo fetch origin $RefSpec
    if ($LASTEXITCODE -ne 0) { throw 'Git fetch failed.' }

    git -C $Repo worktree add $Worktree "origin/$Branch"
    if ($LASTEXITCODE -ne 0) { throw 'Git worktree creation failed.' }

    $Script = Join-Path $Worktree 'scripts\probe_attempt_ledger_remote_d1_cloudflare_preview_readonly.ps1'
    & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File $Script -NewDatabaseId $DatabaseId

    if ($LASTEXITCODE -ne 0) { throw "Remote preview probe failed. ExitCode=$LASTEXITCODE" }

The script uses port 8793, captures response and streamed Worker logs, redacts the ephemeral token, writes evidence under artifacts\remote-d1-worker-binding, calculates SHA256, and copies the concise report to the clipboard. It stops the Wrangler process tree and removes the temporary local config in its finally block.

## Interpretation

| Result | Interpretation |
|---|---|
| HTTP 200 with ready: true | Remote Worker + remote D1 query succeeded. This strongly localizes the prior failure to the local Miniflare remote-binding/proxy path; it does not prove all repository operations. |
| HTTP 503 with the same internal D1 error | Failure reproduces with Worker execution on Cloudflare; investigate the D1 service/account/database path rather than Miniflare dispatch. |
| HTTP 503 with a different D1 error | Preserve the exact diagnostic and classify separately; do not infer root cause from status alone. |
| No response / no preview readiness | Infrastructure/auth/preview startup failure; this does not establish D1 query failure. |
| Response arrives but marker is absent from streamed logs | Treat marker capture as inconclusive; use response and Wrangler logs together. |

A successful wrangler d1 execute --remote SELECT 1 remains a separate CLI path and must not be treated as equivalent to a Worker binding query.

## Status

This document and script define the next diagnostic only. The probe has not been run by this change. Do not mark Remote D1 healthy until an operator supplies the resulting evidence file and SHA256.
