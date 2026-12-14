# Handoff status — Runner signals and result replies (2026-12-13)

This report is for handoff to another reviewer. It was written after a read-only
inspection of the repository, the remote D1 database and the deployed Worker.
It contains no secret values and no real account data.

## 1. What was done

1. Result-reply pipeline implemented in `src/signals/*` and
   `src/diagnostics/result-reply-worker.mjs`:
   - `gold-pip-convention.mjs`: XAUUSD pip size 0.1.
   - `runner-result-reply-source.mjs`: reads stored Runner events and maps them
     to a result (TP level, risk-free, stop loss) from price, not from text.
   - `signal-result-reply-text.mjs`: per-channel reply text.
   - `verified-result-reply-reservation.mjs`: reserves one reply per channel.
   - `result-reply-auto-approval.mjs`: approves a reserved reply with no human step.
   - `result-reply-sweep.mjs`: finds stored Runner signals of one account and
     reserves their replies.
   - `runner-signal-publication.mjs`: publishes the first signal to all four
     channels, one outbox event per channel.
2. Learning migrations `0007`–`0012` written, then applied to the remote
   database `nexora-ledger-wb-20261206`. A SQL backup was taken before the
   migration.
3. The result-reply Worker was deployed as `nexora-result-reply-ci`. The bot
   token was stored as a Worker secret. The four channel IDs were checked with
   `getChat` and set as Worker variables. `GET /health` answers `status: ok`.
4. The go-live checklist `MONDAY_RUNNER_SIGNAL_CHECKLIST_20261215.md` was updated
   with the real state of sections 1–3.

## 2. Last successful step

The Worker deploy on 2026-12-13 was verified: version `a1dc2b43-…` serves 100% of
traffic and `/health` returns `{"service":"nexora-isolated-worker","status":"ok"}`.

## 3. Where it stopped

File `src/diagnostics/result-reply-worker.mjs`, function `runResultReplySweep`,
first guard:

```js
if (!env.RESULT_REPLY_SERVER_NAMESPACE || !env.RESULT_REPLY_ACCOUNT_FINGERPRINT) {
  return Object.freeze({ status: "SWEEP_NOT_CONFIGURED" });
}
```

The variable `RESULT_REPLY_ACCOUNT_FINGERPRINT` is empty, so every scheduled run
stops before it reads or writes anything.

## 4. Why it stopped

The account fingerprint is not stored anywhere in the project. It is derived from
private values:

```python
# scripts/reporting/collect_mt5_history_readonly.py
message = (str(account.server) + "\0" + str(account.login)).encode("utf-8")
digest  = hmac.new(key.encode("utf-8"), message, hashlib.sha256).hexdigest()
return "sha256:" + digest
```

The inputs are the MT5 server name, the MT5 login and the secret
`NEXORA_ACCOUNT_FINGERPRINT_KEY` (at least 32 UTF-8 bytes). None of them is in
this repository, in the local environment or in D1. Only the test value
`sha256:aaaa…` exists, in test fixtures.

## 5. Written but not tested against real data

- Publication and reply reservation against a real account: only synthetic
  tests and local D1 have run.
- The remote D1 tables exist but hold no rows (see section 6), so the sweep
  cannot be exercised end to end.
- The read-only Runner relay (checklist section 5) was never started.

## 6. Remote data state (read-only query)

| Item | Value |
| --- | --- |
| Tables | 34 |
| Rows in `d1_migrations` | 13 |
| `runner_lifecycle_event_evidence` | 0 |
| `runner_ingest_batch_receipts` | 0 |
| `signal_publication_events` | 0 |
| `signal_publication_deliveries` | 0 |

## 7. Runner to D1 path

| Part | State |
| --- | --- |
| `NEXORA_ACCOUNT_FINGERPRINT_KEY` | Not set. Name known, value unknown. |
| HMAC-SHA256 fingerprint derivation | Implemented in `collect_mt5_history_readonly.py`; tested with unit tests only. |
| Fingerprint contract `sha256:<64 lowercase hex>` | Implemented and enforced in every reader and route. |
| V3.1 Runner adapter | Implemented (`src/signals/runner-signal-publication.mjs`, `runner-result-reply-source.mjs`). |
| Relay core `v31_runner_jsonl_relay_core.py` | Implemented, tested with unit tests only; not running. |
| Ingest routes `/admin/api/reporting/runner-source/atomic-ingest` and the lifecycle-event route | Implemented but off by default (`enableAtomicRunnerIngest`, `enableGoldReportingIngest`). |
| Table `runner_lifecycle_event_evidence` | Created by migration `0008`; empty. |
| `sweepResultReplies` | Implemented; returns `NO_RUNNER_SIGNALS` on an empty table. |

`NO_RUNNER_SIGNALS` has one cause here: the first query of the sweep finds no
row in `runner_lifecycle_event_evidence` for that server namespace and account.
That is expected while no Runner data is ingested.

## 8. Tests (run on this machine, 2026-12-13)

| Suite | Result |
| --- | --- |
| `node --test tests/` | 664 passed, 0 failed |
| `python -m unittest tests.reporting.test_v31_runner_jsonl_relay_core` | 16 passed |
| `python -m unittest` for the extractor and the MT5 collector | passed |
| `python -m unittest discover -s tests/reporting` | 69 run, 4 errors |

The 4 errors are all `ssl.SSLError: [SSL] unknown error` raised while the upload
tests start a local HTTPS server with Python 3.13 on Windows. They come from the
local TLS stack, not from the uploader logic; the same 4 tests are the only
failures.

CI: the repository has `security-tests.yml` and `runner-atomic-ingest.yml`, both
triggered by pull requests. This branch has no pull request, so no workflow ran
for it.

## 9. Git

- Branch: `research/p0-stabilization-20261212`.
- Working tree was clean before this report.
- 17 local commits were not on GitHub; they were pushed on 2026-12-13.
- No merge into `develop` or `main`.
- Local files `wrangler.result-reply.local.toml` and
  `wrangler.remote-ledger.local.toml` stay untracked and ignored.
- No pull request exists for this branch.

## 10. What is ready and what is not

Ready:

- Code for publication and result replies, with 664 passing tests.
- Database schema on the remote D1.
- Deployed Worker, bot secret and four verified channels, with sending off.

Not ready:

- The account fingerprint value.
- Runner data in D1 (relations, results).
- The read-only relay.
- Any real end-to-end run.

## 11. Required before the next step

1. The Runner owner provides the fingerprint: either the value
   `sha256:<64 hex>`, or the MT5 server name, the login and the
   `NEXORA_ACCOUNT_FINGERPRINT_KEY` secret so it can be derived. The same value
   must be used by the relay and by the Worker.
2. A read-only copy of the Runner event file (JSONL) to import.
3. Owner approval to run the reserve-only pass, then to set
   `RESULT_REPLY_AUTO_DELIVER` to `true`.

## 12. Suggested next step

Set the fingerprint, keep `RESULT_REPLY_AUTO_DELIVER = "false"`, run one sweep
from the admin route, and check the reserved rows in
`signal_publication_deliveries` before any Telegram message is sent.
