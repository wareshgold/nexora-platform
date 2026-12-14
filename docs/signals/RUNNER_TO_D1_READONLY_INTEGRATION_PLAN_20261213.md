# RUNNER_TO_D1_READONLY_INTEGRATION_PLAN

Status: read-only planning document for branch `research/p0-stabilization-20261212`.
It changes no runtime state. No Telegram send, no reservation, no auto delivery, no
MT5 trading action and no migration apply is part of it.

Scope: connect the real V3.1 Runner event file to the existing NEXORA D1 ledger,
read-only, with durable receipts and no replay.

---

## 1. Branch history compared with earlier branches and PRs

The P0 branch is 758 commits ahead of `origin/develop`. It does not add a new
lineage: it stacks the six merged research lines and then adds 18 own commits.

| PR | Head commit | Topic | In P0 branch |
| --- | --- | --- | --- |
| #31 | `1945e7e` | V3.1 Runner signal adapter | yes (ancestor) |
| #32 | `5b11357` | V3.1 live relay contract | yes (ancestor) |
| #33 | `ed2cf7f` | V3.1 relay JSONL core | yes (ancestor) |
| #34 | `c358d6e` | V3.1 relay ACK recovery | yes (ancestor) |
| #35 | `66eb62f` | V3.1 atomic ingest receipts | yes (ancestor) |
| #36 | `5ad8675` | V3.1 persisted signal projection | yes (ancestor) |

Checked with `git merge-base --is-ancestor` against each PR head. No commit of the
P0 branch exists only on another branch, and no other branch contains the 18 P0
commits (checked with `git branch -r --contains` for all of them).

The 18 own commits, in order:

| Commit | Kind | Main files |
| --- | --- | --- |
| `4f24c54` | code | `signal-best-outcome-resolver`, `signal-publication-filter`, `signal-result-followup`, `telegram-outbox-delivery-adapter` |
| `a6fbcf4` | refactor | `signal-result-followup` |
| `c8848e7` | code | `verified-result-reply-reservation` |
| `5710946` | code | VIP destination for result replies |
| `6eb2e90` | code | `result-reply-admin-route`, `runner-result-reply-source`, `signal-result-reply-text`, `access-control` |
| `176efbc` | code | `result-reply-sweep`, `result-reply-auto-approval`, Worker entry |
| `c0f41a5` | code | `gold-pip-convention`, price-based result mapping |
| `5ae43e6` | code | automatic publication and reply, `wrangler.result-reply.toml` |
| `7066c89` | code | public channels also get the first signal |
| `a9dcfbe` | docs | Monday checklist |
| `0abfdfb` | docs + code | standalone result post is a fallback |
| `6e6f84f` | refactor | drop unused `sourceEventBaseId` |
| `db440cb` | docs | target D1 confirmed |
| `22d35c9` | docs | remote migrations applied |
| `19feb90` | chore | ignore local config files |
| `e171b63` | docs | Worker deploy recorded |
| `188a999` | docs | channels and secret recorded |
| `a67768e` | docs | handoff status report |

Conflict check: the 18 commits touch `src/signals/*`, `src/diagnostics/*`,
`src/worker/create-worker.mjs` and `tests/signals/*`. PRs #31–#36 touch
`src/reporting/*`, `db/migrations/*` and `scripts/reporting/*`. The overlap is one
line in `src/worker/create-worker.mjs` (route maps), and it is already merged in
this branch: the atomic route is registered next to the reporting routes.

## 2. Migrations and database binding

`db/migrations` holds 12 numbered files, not 13: `0009` exists twice with
different names. All 12 are applied to the remote database: `d1_migrations` holds
13 rows because `0009` counts twice.

| File | Tables added | Owner line |
| --- | --- | --- |
| `0001` security core | sessions, principals, audit | security |
| `0002` admin identity | admin identity | security |
| `0003` login rate limits | rate limit | security |
| `0004` signal outbox | `signal_publication_events`, `signal_publication_deliveries` | result reply |
| `0005` attempt ledger | attempt ledger | security |
| `0006` ledger transition guard | triggers | security |
| `0007` MT5 deal evidence | `mt5_history_deal_evidence` | MT5 history |
| `0008` Runner event evidence | `runner_lifecycle_event_evidence`, `runner_lifecycle_event_conflicts` | relay target |
| `0009` source quarantine | `runner_source_record_evidence`, `runner_source_record_quarantine`, `runner_ingest_batch_receipts` | relay target |
| `0009` gold report atomicity | gold report tables | gold report |
| `0010` durable publication authorization | authorization tables | publication |
| `0011` publication approval evidence | approval evidence | publication |
| `0012` ingest projection staging | `runner_ingest_projection_batch_staging` | relay target |

There is no `0013`. A file named `0013` must not be created while the remote
schema is only documented up to `0012`.

Database binding, read from the local (ignored) config files:

| Consumer | Database | Name | ID |
| --- | --- | --- | --- |
| Relay ingest target (Worker `nexora-result-reply-ci`) | same | `nexora-ledger-wb-20261206` | `71767c9a-…547` |
| Result-reply sweep and publication | same | `nexora-ledger-wb-20261206` | `71767c9a-…547` |
| Migration runner | same | `nexora-ledger-wb-20261206` | `71767c9a-…547` |

One database serves all three. There is no separate relay database. The other two
D1 databases on this account (`nexora-attempt-ledger-staging-20261205`,
`nexora-p0-isolated-test`) do not hold the Runner tables and must not be used.

Current row counts on the remote database: 34 tables, 13 migration rows, and zero
rows in every Runner and signal table.

## 3. Ingestion contract for a real V3.1 Runner JSONL file

Endpoint: `POST /admin/api/reporting/runner-source/atomic-ingest`
(registered only when the Worker option `enableAtomicRunnerIngest` is `true`).

Headers:

| Header | Value |
| --- | --- |
| `content-type` | `application/json; charset=utf-8` |
| `X-NEXORA-Payload-SHA256` | lowercase hex SHA-256 of the exact body bytes |

Body:

```json
{
  "account": {
    "serverNamespace": "<MT5 server name, e.g. the broker namespace>",
    "accountFingerprint": "sha256:<64 lowercase hex>"
  },
  "relay": {
    "protocolVersion": 1,
    "batchId": "<64 lowercase hex>",
    "sourceIdentity": "<stable identity of the source file>",
    "framingMode": "JSONL",
    "startOffset": 0,
    "endOffset": 1234
  },
  "sourceRecords": [
    {
      "byteStart": 0,
      "byteEnd": 123,
      "rawRecordBase64": "<exact source bytes of one line, LF included>",
      "rawRecordSha256": "<64 lowercase hex of those bytes>",
      "event": { "event": "…", "symbol": "…", "signal_id": "…" }
    }
  ]
}
```

Rules the server enforces:

1. `sourceRecords` holds 1 to 500 items. The body is limited to 2 MiB.
2. Ranges are half-open, contiguous, ordered and must cover `[startOffset,endOffset)`.
3. `rawRecordBase64` must decode to exactly `byteEnd - byteStart` bytes and end
   with `\n`; a `\r\n` line ending is allowed and kept byte-exact.
4. `rawRecordSha256` is computed over the exact record bytes, terminator included.
5. `batchId` is `sha256` over `{sourceIdentity, startOffset, endOffset, eventSha256[]}`
   with sorted keys and no spaces.
6. Malformed JSON, invalid UTF-8 or a non-object record rejects the whole batch.
7. The last incomplete line is not sent; it stays in the buffer.
8. The server, not the relay, decides accepted versus quarantined. Known event
   types: `PENDING_ORDER_LIFECYCLE`, `PENDING_ORDER_EXPIRED`,
   `MT5_DEAL_HISTORY_QUERY_FAILED`, `POSITION_LIFECYCLE`,
   `TELEGRAM_DEAL_LIFECYCLE`, `TRAIL_UPDATE`, `TRAIL_DEFERRED`. Gold symbols only
   (`XAUUSD` with an optional suffix). Anything else is stored and quarantined.
9. Every source record, every projection, every quarantine row and the receipt
   are written in one D1 `batch()`. A partial write gives no receipt.
10. Same batch id and same body digest returns the stored receipt. Same id with a
    different body, or the same byte range with different bytes, is a conflict and
    a non-200 answer. A conflict is never counted as a duplicate.

Acknowledgement:

```json
{ "ok": true, "complete": true,
  "receipt": { "batchId": "…", "payloadSha256": "…", "sourceReceived": 10,
               "sourceAccepted": 8, "sourceQuarantined": 2,
               "sourceRecordsInserted": 10, "sourceRecordsDuplicated": 0,
               "projectionsInserted": 8, "projectionsDuplicated": 0,
               "quarantinesInserted": 2, "quarantinesDuplicated": 0,
               "conflicts": 0 } }
```

Only a 200 answer with a receipt that matches the in-flight body is a complete
ack. Anything else stops the relay.

## 4. Can the existing relay carry a real event file?

It can build and check an atomic batch, but it cannot read or send yet.

Present in `scripts/reporting/v31_runner_jsonl_relay_core.py`:

| Function | Purpose |
| --- | --- |
| `parse_jsonl_chunk` | byte-exact line framing, keeps an incomplete tail |
| `deterministic_batch_id` | stable batch identity from range and event hashes |
| `build_atomic_batch_payload` | exact body bytes, digest and header value |
| `atomic_acknowledgement_is_complete` | full receipt check against the in-flight body |
| `make_checkpoint`, `validate_checkpoint`, `verify_consumed_prefix` | local cursor state, fail-closed |
| `write_checkpoint_atomic` | temp file plus replace |
| `checkpoint_after_atomic_complete_ack` | checkpoint moves only after a complete ack |

Missing, and required before a real run:

1. No HTTP client. The core sends nothing. `upload_runner_lifecycle_event_export.py`
   posts the older non-atomic export format to `/runner-events/ingest`, so it
   cannot replace the atomic path.
2. No file watcher or loop. Nothing reads the live Runner file.
3. The Worker does not enable the routes. `src/diagnostics/result-reply-worker.mjs`
   calls `createNexoraWorker` with only `enableResultReply: true`, so
   `enableAtomicRunnerIngest` is off and the path answers 404.
4. No proven admin authorization for this Worker. The uploaders need
   `NEXORA_REPORTING_ACCESS_CLIENT_ID`, `NEXORA_REPORTING_ACCESS_CLIENT_SECRET`,
   `NEXORA_REPORTING_SESSION_COOKIE` and `NEXORA_REPORTING_CSRF_TOKEN`. None is
   configured for `nexora-result-reply-ci`.
5. The live framing is not attested. The core only supports JSONL. The Runner file
   must be proven to be one JSON object per line before any batch is built.

Answer: the relay cannot yet ingest a real file end to end, and the core itself
must not be duplicated. The next work is one thin sender plus one opt-in flag, not
a new pipeline.

## 5. Account fingerprint on the Runner host (read-only)

The value is `"sha256:" + HMAC-SHA256(key, server + "\0" + login)`, computed by
`_resolve_account_fingerprint` in
`scripts/reporting/collect_mt5_history_readonly.py`.

Safety rules for the local step:

- The HMAC key stays on the Runner host only. It is read from
  `NEXORA_ACCOUNT_FINGERPRINT_KEY` or typed into a secure prompt.
- The MT5 login and server name are read in memory and never printed, logged or
  written to a file.
- Only the final fingerprint and a format check are printed.
- Only `mt5.initialize()` and `mt5.account_info()` are called. No order, no
  position and no history call is made. `mt5.shutdown()` is always called.
- The value is not a secret, but it must still not be committed. It goes into
  `wrangler.result-reply.local.toml` (ignored) and into the relay configuration on
  the Runner host.

The helper script is `scripts/operations/derive_account_fingerprint.ps1`. It calls
the existing derivation function and adds no new rule.

## 6. PowerShell instructions for the Runner host

Run in a normal PowerShell window on the Runner host, while the MT5 terminal is
open and connected to the same account:

```powershell
# 1. Go to the repository copy on the Runner host.
Set-Location 'F:\NEXORA\nexora-platform-p0-stabilization-20261212'

# 2. Keep the HMAC key in the process environment only, then delete it after.
$secure = Read-Host -AsSecureString 'Paste NEXORA_ACCOUNT_FINGERPRINT_KEY'
$env:NEXORA_ACCOUNT_FINGERPRINT_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR(
    [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))

# 3. Derive the fingerprint. Nothing is written except the printed result.
powershell.exe -NoProfile -ExecutionPolicy Bypass `
  -File .\scripts\operations\derive_account_fingerprint.ps1 `
  -ExpectedServerNamespace 'OtetGroup-MT5'

# 4. Remove the key from the process environment.
Remove-Item Env:\NEXORA_ACCOUNT_FINGERPRINT_KEY
```

Expected output:

```json
{"status":"OK","fingerprint":"sha256:<64 hex>","formatValid":true,"serverMatchesExpected":true,"loginPrinted":false}
```

This script never starts, stops or reconfigures the MT5 terminal, and it never
touches the order system. It only reads the account identity that the terminal
already shows.

The same value must be set in two places:

- Worker variable `RESULT_REPLY_ACCOUNT_FINGERPRINT`, in the ignored local config
  file, then one more deploy. `RESULT_REPLY_AUTO_DELIVER` stays `"false"`.
- Relay account block on the Runner host.

## 7. Relay prerequisites

| Item | Value or rule | State |
| --- | --- | --- |
| Source file | the Runner lifecycle event file on the Runner host, opened read-only | path and framing not yet attested |
| Framing | `JSONL`, one object per line | must be proven from a read-only sample |
| Transfer path | Runner host to Worker over HTTPS only, no redirect | not built |
| Endpoint | `https://nexora-result-reply-ci.alismith9204-8be.workers.dev/admin/api/reporting/runner-source/atomic-ingest` | route not enabled |
| Worker flag | `enableAtomicRunnerIngest: true` | off |
| Admin auth | Access service token, admin session cookie, CSRF token | not configured for this Worker |
| `serverNamespace` | `OtetGroup-MT5` (already in the Worker config) | set |
| `accountFingerprint` | `sha256:<64 hex>` from section 5 | empty |
| Checkpoint file | outside the Runner directory, not on the source volume | not created |
| Batch bounds | 500 records, 1.5 MB body, inside the 2 MiB route limit | enforced in core |
| Result-reply flags | `RESULT_REPLY_AUTO_DELIVER="false"`, `RESULT_REPLY_AUTO_PUBLISH` unchanged | set |
| Telegram | no delivery route used by the relay | by design |

## 8. Execution steps and acceptance tests

Step 0 — preflight, no writes. Confirm the branch, the deployed Worker version,
`/health`, and that `RESULT_REPLY_AUTO_DELIVER` is `"false"`.
Pass: all four checks match, and `signal_publication_deliveries` is still empty.

Step 1 — fingerprint. Run the PowerShell helper.
Pass: `status` is `OK`, `formatValid` is `true`, `serverMatchesExpected` is `true`,
and no login or server string appears in the output or in any file.

Step 2 — framing attestation. Take a read-only copy of the first 200 lines of the
event file, run `parse_jsonl_chunk` on it, and record only counts and hashes.
Pass: every complete line parses as one object, one tail is deferred, and the
source file mtime does not change.

Step 3 — route enable, still no data. Deploy the Worker with
`enableAtomicRunnerIngest: true` and the fingerprint variable. Do not send data.
Pass: an unauthenticated `POST` to the route answers 403 and the database row
counts stay at zero.

Step 4 — one bounded batch. Send the first batch only, then stop the relay.
Pass: HTTP 200, `complete` true, `conflicts` 0, `sourceReceived` equals the record
count, and the receipt row exists in `runner_ingest_batch_receipts`.

Step 5 — replay and conflict. Resend the same body, then send a body with the same
range and one changed byte.
Pass: the first resend returns the same receipt and adds no rows; the changed body
answers 409 and adds no row.

Step 6 — read-only verification. Query D1 for the counts and the receipt.
Pass: `runner_source_record_evidence` equals `sourceReceived`,
`runner_lifecycle_event_evidence` equals `sourceAccepted`, quarantine rows equal
`sourceQuarantined`, and no signal or delivery row exists.

Step 7 — sweep dry run. Run the sweep with the real fingerprint and
`RESULT_REPLY_AUTO_DELIVER="false"`.
Pass: the result is not `SWEEP_NOT_CONFIGURED`; any reserved row stays `RESERVED`
and no Telegram message is sent.

Step 8 — stop point. Delivery stays off until the owner reviews the reserved rows.

Failure rules for every step: a non-200 answer, a missing receipt, a count
mismatch, an unexpected conflict or an uncertain transport outcome stops the relay
and keeps the checkpoint unchanged.

## 9. Files involved

Read only, no change needed: `db/migrations/0008`, `db/migrations/0009` (source
quarantine), `db/migrations/0012`, `src/reporting/atomic-runner-ingestion-admin-route.mjs`,
`src/reporting/atomic-runner-ingestion-service.mjs`,
`src/reporting/d1-atomic-runner-ingest-repository.mjs`,
`src/reporting/runner-lifecycle-event-adapter.mjs`,
`src/signals/result-reply-sweep.mjs`.

Needed for the next stage, not yet written: a thin sender that calls
`build_atomic_batch_payload` and `atomic_acknowledgement_is_complete`, and one
Worker opt-in flag for the atomic route. No second pipeline.

Existing helper added with this plan:
`scripts/operations/derive_account_fingerprint.ps1`.

## 10. Open questions for the owner

1. Does the real Runner write one JSON object per line, or pretty-printed JSON?
2. Which file identity is stable across restarts: path only, or Windows file id?
3. Which admin identity will the relay use, and does it hold
   `reporting:runner_source:ingest`?
4. Is the source account the same account that already sends signals, so the
   fingerprint in the Worker config matches the ones in the events?
