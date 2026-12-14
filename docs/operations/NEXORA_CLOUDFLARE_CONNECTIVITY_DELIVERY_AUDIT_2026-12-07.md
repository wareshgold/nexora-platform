# NEXORA Cloudflare Connectivity & Delivery Audit — 2026-12-07

**Status:** Phase 1 repository evidence recovered; Cloudflare runtime probe remains unexecuted/unverified.
**Audit base:** `c22bc1d4584faeaba6eb0853e938a5aed9ed195e083cbd79f8b799e6cc175762`
**Protected snapshot:** `snapshot/nexora-status-2026-12-07` at `e299e250c0fb45e4a72bf6ef97b549cf22ec8c4f1ad6b01a4495373a4d6cd7e3`
**Audit branch:** `feature/cloudflare-delivery-audit-20261207`

This is an additive research record. It does not modify the source diagnostic branch or snapshot branch, deploy a Worker, change Cloudflare resources, apply migrations, call Telegram, or touch Runner/MT5/network configuration.

## 1. Git and evidence baseline

- The source commit and snapshot commit both resolve in GitHub.
- The snapshot commit adds only `docs/operations/NEXORA_STATUS_SNAPSHOT_2026-12-07.md`; its recorded source SHA matches the supplied baseline.
- GitHub Actions API reports **zero workflow runs** for source SHA `c22bc1d...`; commit combined status has no status contexts. Do not infer CI pass from the test inventory.
- The snapshot records 135 paths, 28 security/signal test files, and six SQL migrations. The current commit tree confirms migrations `db/migrations/0001` through `0006`, the CI workflow, probe scripts, Worker entrypoints, outbox repository and classifier.
- The repository tree contains no root `package.json`; the workflow invokes `node --test` directly and pins Node 22 and Wrangler 4.171.0. The local Windows Node/Wrangler versions were not observable through GitHub and remain unverified.
- GitHub cannot reveal the user's local working-tree/ignored state. No claim is made that any local worktree is clean.

## 2. Prior diagnostics — do not repeat

### Local Worker + remote D1 binding

Existing records describe:
- Wrangler CLI remote D1 `SELECT 1` succeeded (separate CLI path).
- Local Worker remote binding health returned HTTP 503 after about 21.5 seconds, empty response body and empty Wrangler stderr.
- A dispatch-boundary wrapper was added to distinguish fetch entry/return/throw.
- Earlier workerd TCP attempts timed out while Wrangler's Node process connected. This is a network/runtime-path hypothesis, not a proven root cause.

### Remote Cloudflare Preview

The existing script is `scripts/probe_attempt_ledger_remote_d1_cloudflare_preview_readonly.ps1` (blob SHA `6bf076f2...`). It:
- pins Wrangler 4.171.0 and uses a unique temporary Worker name;
- verifies the supplied D1 UUID with `wrangler d1 info`;
- rewrites a CI-only Wrangler config to the isolated database `nexora-ledger-wb-20261206` / UUID `71767c9a-5433-4b17-8f6d-23fe7b585547`;
- strips `migrations_dir`, starts `wrangler dev --remote`, and makes exactly one authenticated GET to the health route;
- the route runs only `SELECT 1`; no repository method, migration, write, Telegram call, or production deployment is in scope;
- captures HTTP response and logs, then stops the process and removes the temporary config.

The dedicated document `docs/signals/NEXORA_REMOTE_D1_CLOUDFLARE_PREVIEW_PROBE_2026-12-06.md` explicitly says the probe **has not been run**. GitHub search found no committed `cloudflare-preview-probe` evidence artifact. The snapshot also says no conclusive dispatch marker result exists. Therefore this test is **NOT REPEATED** and remains **BLOCKED on local operator execution/evidence**; it must not be called PASS or FAIL.

The dispatch diagnostic report and test wrapper are present. Their existence is not a result. The remote repository-method harness is a separate write-capable test, requiring explicit APPLY and a fresh isolated database; it is not part of this phase.

### Existing source and tests

- `create-worker.mjs` currently mounts health, admin routes, and authenticated Telegram webhook only. No Runner signal ingress route is mounted.
- `D1SignalOutboxRepository` reserves events/destinations and handles claims, state transitions, retry/UNKNOWN/quarantine and exact late-success reconciliation. Its source explicitly says it does not call Telegram.
- The Telegram response classifier is pure and synthetic; it performs no network call or persistence.
- The Telegram access diagnostic only calls `getMe`, `getChat`, and `getChatMember`.
- The send-response contract explicitly states there is no Worker/repository delivery integration.
- Migrations 0004–0006 create the outbox, attempt ledger, append-only audit and transition guards. Their SQL comments prohibit applying them to shared/production D1 without separate approval.
- Existing CI workflow runs security/signal Node tests and local Wrangler D1 migrations/smoke/tamper checks on its configured branches. The diagnostic source branch is not included in its push branch patterns; current SHA has zero Actions runs.

## 3. Preview script review findings

No execution was performed. Static review found:
- Good: exact database UUID check, CI-placeholder config guard, one-binding guard, removal of migrations_dir, one authenticated GET, no synthetic POST, no DB writes, no Telegram.
- Good: unique Worker name and ephemeral token; bounded log tails redact the token; cleanup in finally.
- Operational coupling: hard-coded `C:\NodeJS\npx.cmd`, fixed local port 8793, and local `Get-NetTCPConnection` dependency. These are local-host assumptions, not Cloudflare runtime requirements.
- Evidence UX defect: the script prints `DIAGNOSTICS_COPIED_TO_CLIPBOARD` after `Set-Clipboard` without reading the clipboard back and comparing it. This message does not prove clipboard success. It does not affect the Cloudflare probe itself.
- The script records no explicit Worker execution identifier beyond generated Worker name and streamed marker; preserve Wrangler output and timestamp as primary execution evidence.

Do not edit or rerun this script merely to address the clipboard message before the actual probe. Any correction should be isolated and separately reviewed.

## 4. Current Cloudflare architecture evidence

Official Cloudflare documentation reviewed 2026-12-07:

1. **Remote execution distinction:** Cloudflare states that `wrangler dev --remote` uploads code to a temporary preview environment and executes the Worker on Cloudflare. By contrast, `remote = true` binding mode still executes Worker code locally. This directly supports the existing discriminating experiment.  
   https://developers.cloudflare.com/workers/local-development/  
   https://developers.cloudflare.com/workers/local-development/bindings-per-env/

2. **Binding model:** D1 is a Worker binding, not a database URL. A Cloudflare-hosted Worker accesses D1 through `env.DB`; Cloudflare documents bindings as the preferred native resource access path.  
   https://developers.cloudflare.com/workers/runtime-apis/bindings/

3. **Queues:** Queues is at-least-once, not exactly-once. It can redeliver; idempotency is still required. Current documented limits include 128 KB message size, up to 100 configured retries, retention up to 14 days on Paid (24 hours Free), and DLQ support. Pricing is operation-based; standard operations include 1M/month on Paid then $0.40/million; Free includes 10K/day.  
   https://developers.cloudflare.com/queues/reference/delivery-guarantees/  
   https://developers.cloudflare.com/queues/platform/limits/  
   https://developers.cloudflare.com/queues/platform/pricing/  
   https://developers.cloudflare.com/queues/configuration/dead-letter-queues/

4. **Durable Objects:** each object has a unique address, durable strongly consistent transactional storage, and single-threaded execution; this is useful for coordination/serialization but is not automatically needed when D1 conditional updates already arbitrate claims. DO requests can interleave at awaited I/O boundaries; it is not a substitute for explicit durable state and idempotency.  
   https://developers.cloudflare.com/durable-objects/concepts/what-are-durable-objects/  
   https://developers.cloudflare.com/durable-objects/platform/limits/

5. **Secrets:** sensitive values belong in Worker Secrets, not plaintext Wrangler vars. Secret names/presence can be checked without exposing values.  
   https://developers.cloudflare.com/workers/configuration/secrets/

## 5. Architecture decision — provisional, evidence-gated

| Option | Current assessment | Decision |
|---|---|---|
| A. Cloudflare-hosted Worker + D1 | Removes local workerd-to-remote-D1 dependency from production request path. Native binding is the intended platform model. | **Preferred baseline**, conditional on remote Preview PASS. |
| D. Direct HTTPS ingress to Worker | Runner calls one authenticated HTTPS endpoint; Worker writes to D1 binding. Simple and avoids local D1 connectivity. | **Preferred ingress shape**; no Runner change until contract and staging tests are approved. |
| B. Worker + Queues | Adds buffering and consumer decoupling, but at-least-once redelivery introduces another duplicate/reconciliation boundary. Existing D1 outbox already supplies durable state and bounded claim/retry. | **Defer**. Reconsider if measured burst/backpressure or request-duration requirements justify it. Queue must carry immutable event/delivery IDs; consumer must re-read/claim D1 state and must never blindly repeat an ambiguous Telegram send. |
| C. Durable Objects | Could serialize a narrow per-destination or per-event coordinator, but D1 already uses conditional claim updates and attempt identities. Adds state model, class migrations and operational surface. | **Not justified yet**. Consider only if concurrency tests expose a correctness gap D1 cannot close. |
| E. Tunnel/VPS relay/API gateway | Adds another trust, availability, patching and recovery boundary. A Tunnel is useful for exposing private services, but does not solve a Cloudflare Worker-to-D1 issue when the Worker itself can run on Cloudflare. VPS relay adds ops burden and may become a single point of failure. | **Fallback only** if Preview proves Cloudflare-hosted Worker path unavailable or unacceptable. |

## 6. Next execution sequence and gates

1. **Phase 1 complete for GitHub-visible state; local state incomplete.** Operator-local `git status --short --branch`, ignored evidence inventory, Node version and Wrangler version remain unobserved. Do not clean/reset anything.
2. **Phase 2 — next discriminating action:** execute the existing read-only Preview probe once, against the exact isolated D1 UUID. Capture status/body, marker, stdout/stderr, UTC time, Wrangler version and SHA256. No POST, migration, repository methods or Telegram.
   - PASS only: HTTP 200 and handler response explicitly proves `SELECT 1` succeeded; correlate generated Worker name and logs.
   - FAIL: handler reached and returned bounded D1 error; preserve exact error and classify.
   - BLOCKED: preview/auth/startup/no response without conclusive Worker evidence.
3. If Phase 2 PASS, choose Cloudflare-hosted Worker as the production topology under a separately named staging environment and isolated D1. Do not deploy production.
4. Build a contract-only authenticated `POST /api/v1/signals` route and worker-side tests. Validate auth, bounded body, timestamp/skew, schema, source event identity, payload digest, idempotency, replay handling, destination allowlist and audit trail.
5. Connect ingress to existing D1 outbox. Preserve immutable event identity and per-destination delivery keys.
6. Implement sender orchestration only after D1 schema/runtime tests. Telegram acceptance must satisfy the existing strict evidence contract; transport ambiguity stays UNKNOWN and is not retried.
7. Deterministic fake-Telegram end-to-end tests, then isolated staging D1 repository tests. No real Telegram send until explicit user approval.
8. Controlled staging message only after all prior gates and separate explicit approval. Production remains untouched.

## 7. Gate status

| Gate | Result | Evidence |
|---|---|---|
| Snapshot/source commit recovery | PASS | Both commits and immutable snapshot content fetched |
| Current source implementation audit | PASS (GitHub-visible) | Worker, repository, classifier, contract and migrations inspected |
| Existing preview result recovery | BLOCKED | Existing report says not run; no committed evidence found |
| Preview script static safety review | PASS with noted UX issue | Script source SHA and static inspection |
| Local worktree/Node/Wrangler environment | BLOCKED | Not observable from GitHub |
| Cloudflare Preview runtime | BLOCKED | Must execute existing local script |
| E2E integration | NOT IMPLEMENTED | Snapshot and source confirm missing ingress/send orchestration |
| Telegram controlled staging | NOT AUTHORIZED / NOT STARTED | Requires prior gates and explicit approval |

**Conclusion:** the strongest next step is not TUN/Xray work, Queues or Durable Objects. It is one clean, read-only `wrangler dev --remote` health probe against the isolated database. If it passes, the simplest defensible design is Runner HTTPS → Cloudflare-hosted Worker → D1 outbox/attempt ledger → controlled Telegram sender. Keep the existing Outbox as the source of truth; introduce Queuing or Durable Objects only when a measured requirement proves they are needed.


## 8. Operator output received after the initial audit

The operator supplied the beginning of a Preview run report. It confirms the intended isolated database UUID, temporary remote-preview mode, one GET, SELECT 1 only, and the absence of migrations, repository methods, writes, Telegram calls and production deployment. The report then ends at:

```text
PROBE_ERROR=Proxy environment variables detected. We'll use your proxy for fetch requests.
```

No HTTP_STATUS, RESPONSE_BODY, dispatch marker, or Worker stdout/stderr evidence was included. Therefore the run is **BLOCKED before a provable health response**; it is not evidence that Cloudflare D1 failed.

### Hypothesis: Windows PowerShell 5.1 native stderr handling

The script sets `$ErrorActionPreference = "Stop"` and invokes Wrangler's native `npx.cmd ... d1 info ... 2>&1`. A non-fatal Wrangler warning emitted on stderr may be surfaced by Windows PowerShell 5.1 as a NativeCommandError and promoted to a terminating error before the remote preview starts. The warning text and missing HTTP fields are consistent with this hypothesis, but do not prove it.

### Safe corrective change

On this audit branch only, the D1 preflight invocation now temporarily sets `$ErrorActionPreference = "Continue"` while collecting merged native output, restores the prior preference in `finally`, and continues to use the native exit code plus exact database UUID match as the success gate. This is a narrow PowerShell compatibility fix; it does not suppress a nonzero Wrangler exit or relax the database identity check.

- Updated script: `scripts/probe_attempt_ledger_remote_d1_cloudflare_preview_readonly.ps1`
- Fix commit: `701aafc29f5eb695f81f3a996b8905ef65006a1d8db214a16d06aff27a248330`
- New script blob: `0ecca800dda38d3530033ee3de415af879ae77b430670ff4d31c20bfca6fb4e1`
- Runtime verification: **NOT YET RUN**. Do not mark the original probe PASS or FAIL.

Next action is to inspect the existing local evidence/log files from the interrupted run, then run the corrected script exactly once only if those files confirm no HTTP request was issued and no completed Preview result exists. Preserve the interrupted run's evidence; do not overwrite it.


## 9. Two completed Preview attempts: request reached ProxyWorker, Worker dispatch unproven

The operator supplied six local artifacts from two attempts (timestamps 2026-12-06T11:13:53Z and 2026-12-06T12:26:51Z). Each attempt contains a report, stdout log and stderr log.

Both attempts show:

- Wrangler reported the local preview listener ready on `127.0.0.1:8793`.
- Exactly one authenticated GET was sent to `/__test/attempt-ledger/health`.
- HTTP 500 response body: `Error: internal error; reference = <opaque-reference>`.
- stderr: `Error inside ProxyWorker ... GET ... (failed after 3 attempts): internal error`.
- No `[NEXORA_REMOTE_D1_DISPATCH_PROBE]` marker was captured.

Classification: **BLOCKED at the Wrangler/Miniflare ProxyWorker request path; Worker fetch entry and D1 query are not proven to have run.** This is not a D1 SQL failure result and not a successful health check. The two opaque reference IDs must be preserved in the original evidence files; do not treat them as credentials.

Artifact SHA256 values supplied by the operator:

| Artifact | SHA256 |
|---|---|
| 20261206T111353Z.stderr.log | `06F8D46DEAC47538FF4DAAD0867DE7577E2A96F36A053A5DF886B46FC6EACE4C` |
| 20261206T111353Z.stdout.log | `F88A010E6A1CD8E02942B6CC94652003EC464B81AF266C904AB73B670B595E68` |
| 20261206T111353Z.txt | `BDE7A631AAF4AABC3946E4B28617759146612317733A487851749B148FC85636` |
| 20261206T122651Z.stderr.log | `9B2D92D996011C83D1F770B5DEE7A0F323B65540A74E0393BD9E7B8141EE36BD` |
| 20261206T122651Z.stdout.log | `47543C4D971A0555633D3014539C1F935DA478C8ADF58BA208E1B5F64D77ECE7` |
| 20261206T122651Z.txt | `C8243D37E32BC6A04F71AF2858222F43BB7DA35397D742D2D691DA99F180BB4F` |

### Related upstream investigation

Cloudflare Workers SDK issue [#15421](https://github.com/cloudflare/workers-sdk/issues/15421) reports internal errors in long-lived remote-binding sessions and a later ProxyWorker failure. Its maintainer discussion links the fetch-only remote-binding RPC-session defect to [PR #15432](https://github.com/cloudflare/workers-sdk/pull/15432), merged 2026-09-08. That PR lazily creates the unused RPC/WebSocket session and explicitly explains that fetch-only D1/R2 requests used HTTP while an unrelated eager RPC session generated delayed internal errors. The fix was included in Wrangler 4.131.0; this probe pins 4.171.0, so simply upgrading Wrangler to a version containing that fix is not a justified next action.

Important distinction: PR #15432 addresses delayed background errors from an unused RPC session; it does **not** establish the cause of these immediate GET failures that return HTTP 500 after three ProxyWorker retries. The upstream issue also describes longer-session degradation, so it is related evidence, not a proven root cause for this reproduction.

Other upstream reports document ProxyWorker failures in environments with HTTP proxy variables or TLS interception. This makes the proxy/network path a testable hypothesis, especially because Wrangler logged that proxy environment variables were detected. However, the current evidence does not prove that the configured proxy caused the failure. Do not change system proxy, v2rayN/Xray/TUN, certificates, or account configuration as part of this investigation.

### Next diagnostic gate

1. Preserve all six artifacts; do not rerun the old script.
2. Record the names (not secrets) of proxy-related environment variables and their sanitized scheme/host/port, plus WinHTTP proxy state. Do not expose credentials or full proxy URLs.
3. Review Wrangler debug logs and Cloudflare reference IDs for both attempts.
4. Design one isolated, reversible, process-scoped A/B only after the proxy inventory is understood. No machine-wide proxy changes. One GET / SELECT 1 maximum per approved attempt.

The PowerShell stderr-handling patch from commit `701aafc` remains a separate compatibility fix. It does not address the observed ProxyWorker HTTP 500 and has not been runtime-verified.


## 10. Process proxy inventory and corrected NO_PROXY interpretation

The operator supplied a read-only process/Windows proxy inventory at 2026-12-07 11:23:41 +03:30:

- `HTTP_PROXY` and `HTTPS_PROXY` point to the local proxy endpoint `127.0.0.1:10808`; lowercase variants are also set.
- `NODE_USE_ENV_PROXY=1`.
- `no_proxy` is set and takes precedence over uppercase `NO_PROXY` in Node.js.
- WinINET proxy is enabled; WinHTTP is configured for direct access.
- Local proxy port 10808 is listening.
- No network request or D1 request was made during this inventory.

A follow-up read-only check reported that the effective lowercase `no_proxy` list contains exact host entries matching both `localhost` and `127.0.0.1`. It also reported that literal entries `localhost:8793` and `127.0.0.1:8793` are absent.

**Correction to the diagnostic interpretation:** absence of host:port literal entries does not mean port 8793 is proxied. Node.js documents a bare hostname/IP entry as an exact host match, with a port suffix supported only when a port-specific exception is desired. Therefore the bare `localhost` and `127.0.0.1` entries should bypass the proxy for all ports, including 8793. The earlier helper's `*_PORT_8793_BYPASSED=False` fields were naive exact-string checks, not Node's effective matching algorithm, and must not be used as evidence that the loopback GET traversed the proxy.

Source: Node.js HTTP documentation, Built-in Proxy Support / NO_PROXY Format: https://nodejs.org/api/http.html

### Updated interpretation and next gate

- The local client request to `http://127.0.0.1:8793/...` is expected to bypass the configured proxy based on the observed `no_proxy` host entries.
- This reduces the likelihood that the **local loopback HTTP request itself** was sent through the proxy.
- It does not rule out proxy influence on Wrangler's separate outbound Cloudflare control-plane / remote-preview connections, because those destinations are external and may still use the configured proxy.
- WinINET and WinHTTP differences are recorded as environment context only; no causal conclusion follows from them.
- Do not change global proxy settings, v2rayN/Xray/TUN, certificates, or disable `NODE_USE_ENV_PROXY` yet.
- Next investigation should distinguish Wrangler's outbound Cloudflare connection path from the local ProxyWorker-to-handler dispatch path using existing debug logs/reference IDs first. Only if those logs are insufficient should a process-scoped, reversible A/B be designed; it must preserve the machine environment and verify whether direct outbound access is possible before any Preview request is sent.

**Gate status:** proxy inventory PASS; loopback-proxy hypothesis weakened; root cause remains BLOCKED / unconfirmed; no new Cloudflare or D1 requests performed.
