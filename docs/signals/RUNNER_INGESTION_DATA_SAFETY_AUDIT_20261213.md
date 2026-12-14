# RUNNER_INGESTION_DATA_SAFETY_AUDIT

Status: read-only audit for branch `research/p0-stabilization-20261212`.
No D1 write, no Worker route enable, no reservation, no Telegram send, no event
file change, no Runner or MT5 change. `AUTO_DELIVER` stays `false`.

Source file:
`F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl`
Size 4,008,905 bytes, 9,749 records, SHA-256 `a68c27e2…b254e2df`.
No login value, server value or event payload value is printed here.

## 1. The 18 account-field records

All 18 records are quarantined, because `START` and `STARTUP_BROKER_RECOVERY`
are not in the adapter allow-list.

| Event | Records | Sensitive fields | Other fields |
| --- | --- | --- | --- |
| `START` | 14 (records 2, 1077, 2600, 2613, 2975, 4293, 4301, 4304, 4307, 4310, 5492, 7564, 7572, 8970) | `account_login` (integer), `account_server` (string) | `ts_utc`, `event`, `mode`, `config`, `account_trade_mode`, `canonical` |
| `STARTUP_BROKER_RECOVERY` | 4 (records 5491, 7563, 7571, 8969) | `account_identity` (22-character string) | `ts_utc`, `event`, `symbol`, `version`, `orders_recovered`, `positions_recovered`, `account_inventory`, `canonical` |

`account_identity` is not a fingerprint: it is 22 characters, has no colon and
does not match `^sha256:[0-9a-f]{64}$`. So the event file holds no fingerprint
that could be compared with NEXORA.

**Which fields NEXORA needs:** none of the three sensitive fields. No module
reads `account_login`, `account_server`, `account_identity`,
`account_trade_mode`, `config`, `mode` or `account_inventory`. The code reads
only:

| Consumer | Fields used | Source |
| --- | --- | --- |
| Adapter | `event`, `symbol`, `ts_utc`, `signal_id`, `order`, `position`, `position_id`, `deal` | `src/reporting/runner-lifecycle-event-adapter.mjs` |
| Atomic repository | `event`, `symbol`, `ts_utc`, `signal_id`, `order`, `position`, `deal` | `src/reporting/d1-atomic-runner-ingest-repository.mjs:196-211` |
| Relay core | the exact record bytes; parses the whole object | `scripts/reporting/v31_runner_jsonl_relay_core.py` |
| D1 evidence | identity columns and the full `raw_event_json` of accepted events | migration `0008` |
| Result reply | stored accepted events, `signal_id`, price fields, `candidate` object | `src/signals/runner-result-reply-source.mjs` |

**Separation is not possible in the current pipeline.** The atomic contract keeps
record bytes exact (`raw_record_bytes`, `rawRecordSha256`) and requires contiguous
ranges that start at byte 0 and leave no gap. The 14 `START` records are spread
through the file, so they cannot be excluded without breaking contiguity. Any
rewrite, redaction or re-serialization would change the record digest and is
rejected by design.

Result: the whole object, login included, would be stored in D1 as a BLOB. The
only audit value of these records is `ts_utc` (run start and restart times).
That value can be kept without the account fields, but only if the source stops
writing them or the relay sends a boundary that excludes them. Both are owner
decisions.

## 2. Accepted types and quarantine analysis

Written by the adapter (`SUPPORTED_EVENTS`), 4,979 records (51.1%):

| Event | Count |
| --- | --- |
| PENDING_ORDER_LIFECYCLE | 1,335 |
| TRAIL_DEFERRED | 1,037 |
| TELEGRAM_DEAL_LIFECYCLE | 1,021 |
| POSITION_LIFECYCLE | 813 |
| TRAIL_UPDATE | 447 |
| MT5_DEAL_HISTORY_QUERY_FAILED | 315 |
| PENDING_ORDER_EXPIRED | 11 |

Quarantined, 4,770 records (48.9%), 18 types:

| Event | Count | Consumer that needs it |
| --- | --- | --- |
| TELEGRAM_SIGNAL_RETRY | 928 | none |
| SESSION_GATE | 715 | none |
| **CANDIDATE** | **715** | publication adapter, result-reply price profile |
| **ORDER_ATTEMPT** | **715** | none directly; context for ORDER_RESULT |
| **ORDER_RESULT** | **715** | publication adapter |
| TELEGRAM_SIGNAL | 530 | none |
| EXECUTION_BLOCKED | 181 | none |
| DAILY_SUMMARY | 115 | none |
| PENDING_ORDER_TTL_SKIPPED | 79 | none |
| **STARTUP_BROKER_RECOVERY** | **14** | none; carries `account_identity` |
| **START** | **14** | none; carries login and server |
| START_TELEGRAM | 14 | none |
| ENTRY_BLOCKED_ACTIVE_OWN_EXPOSURE | 12 | none |
| TELEGRAM_PENDING_EXPIRED | 11 | none |
| TELEGRAM_DEAL_NOTIFICATION_DELIVERED | 8 | none |
| MT5_LIFECYCLE_QUERY_FAILED | 2 | none |
| BANNER_ONLY_TELEGRAM | 1 | none |
| MT5_POSITION_LIFECYCLE_QUERY_FAILED | 1 | none |

**Quarantine stores raw bytes in D1:** yes.
`runner_source_record_evidence.raw_record_bytes` receives the exact bytes for
every record, accepted or quarantined. The quarantine table adds a reason only.

**Result Reply and publication depend on quarantined types.** This is the
blocking finding:

- `publishRunnerSignals` reads `runner_lifecycle_event_evidence` and needs
  `CANDIDATE` and `ORDER_RESULT` pairs. `src/signals/v31-runner-signal-adapter.mjs:106`
  takes only those two types. All 1,430 such records are quarantined, so
  publication finds no signal.
- `readRunnerResultReplyEvents` builds its price profile from a record with
  `event === "CANDIDATE"`. All 715 `CANDIDATE` records are quarantined, so the
  profile is always empty. 0 records carry `result_pips`. Therefore every
  `TRAIL_UPDATE` and `TRAIL_DEFERRED` record ends as
  `RUNNER_RESULT_PIPS_NOT_IN_SOURCE_RECORD`, and no result reply is reserved.
- The sweep itself needs only `signal_id` in evidence, which accepted types do
  carry. It would find signals but classify none.

**Order and linkage in quarantine:** record order is preserved by `byte_start`
inside one batch, the `batch_id` on both rows, and the receipt byte range. Event
type is stored, but `signal_id`, `order_ticket`, `position_ticket` and
`deal_ticket` are NULL for quarantined rows, and `projection_evidence_id` is
NULL. So a quarantined record can be found and ordered only through its raw JSON.
There is no structured link between a quarantined event and an accepted event.

## 3. Source identity proposal (not canonical)

Current contract, from `0009` and `d1-atomic-runner-ingest-repository.mjs`:
`sourceIdentity` is an opaque string of 1 to 256 characters, supplied by the
caller, unique per `(server_namespace, account_fingerprint, source_identity)`,
and it holds the contiguous byte cursor per identity. There is no generation
field and no derivation function.

Proposal for owner review, not applied:

```
sourceIdentity = "runner:" + version + ":" + compactUtc(firstRecord.ts_utc)
example shape: runner:SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101:20261103T061640.662569Z
```

| Requirement | How it holds |
| --- | --- |
| Stable across restart | The first record of an append-only file never changes. |
| Different for a new generation | A new run starts a new file with a new first `ts_utc`. |
| Compatible with the checkpoint | It is a plain string under 256 characters; a new value starts at byte 0, an old value stays with its cursor. |
| No sensitive account data | It uses only the public strategy version and a timestamp. |
| Replay behavior | If an old file is copied into a new one, the identity is unchanged and the same byte ranges deduplicate in D1. |

Weaknesses to review: a copied prefix keeps the old identity, and two files that
start with the same timestamp prefix would collide. The version string is one
value today (`SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101`). The Windows file id
observed earlier is not part of the proposal.

## 4. Fingerprint contract

One contract exists, in `scripts/reporting/collect_mt5_history_readonly.py`,
`_resolve_account_fingerprint`:

- Key: `NEXORA_ACCOUNT_FINGERPRINT_KEY`, at least 32 UTF-8 bytes, read from the
  process environment or the secure prompt of the helper script.
- Message: `str(account.server) + "\0" + str(account.login)`, UTF-8.
- Digest: `HMAC-SHA256(key, message)`, printed as `sha256:<64 lowercase hex>`.
- No JavaScript module derives or validates a key. The Worker and every reader
  only validate the final `sha256:` format. So the key never needs to leave the
  Runner host.
- The extractor takes an already-computed fingerprint; it never derives one.

**Key delivery, in order of preference for the first ingestion:**

1. Interactive hidden prompt for one preflight or one sender run. The key exists
   only in that process. This is what `runner_source_preflight.ps1` does now.
2. Windows Credential Manager, read into the process at start. Needed later for
   an unattended sender. Owner decision.
3. DPAPI-protected file for the same user on the Runner host. Also owner
   decision.

Never: repository, `.toml`, `.env` in the repo, command line, logs, chat, or a
D1 row.

**Consistency check to run before any send:** derive the fingerprint on the
Runner host, then compare it with `RESULT_REPLY_ACCOUNT_FINGERPRINT` in the
ignored Worker config. They must be byte-identical. The event file cannot help:
it contains no fingerprint.

**Risk:** the key has no rotation plan. A rotated key changes the fingerprint and
splits history across two identity values. Treat the key as long-lived until an
owner approves a migration plan.

## 5. Data retention risks

1. **Immutable account data.** `runner_source_record_evidence` blocks UPDATE and
   DELETE with triggers. Once the 18 records are inside a batch, the login cannot
   be removed by SQL. Only a restore or a schema change can remove it.
2. **Conflicts keep copies.** `runner_source_record_conflicts.incoming_raw_record_bytes`
   stores incoming bytes, so a conflict on a sensitive range adds a second copy.
3. **Quarantine is not private.** Quarantine changes the disposition only. The
   raw payload, account fields included, stays in the evidence table.
4. **Backups.** Any D1 export or SQL backup taken after ingestion contains the
   same bytes.
5. **Half the file has no structured use.** 4,770 records are stored but
   unreadable to the current code beyond their raw JSON, which increases
   retention cost without adding query value.
6. **No deletion policy.** No table has a retention window or a deletion path.

## 6. Safe ingestion architecture proposal (not applied)

1. **Decide the sensitive-record policy first.** Options: (a) accept storage of
   the 18 records and restrict D1 access, (b) owner changes the Runner to stop
   writing account fields and starts a new file generation, then ingest only the
   new file, (c) owner approves a reviewed redaction step before hashing, which
   changes the byte evidence and needs a contract revision.
2. **Decide the event coverage second.** Either accept that publication and
   result reply cannot run with the current 7-type allow-list, or approve a
   reviewed adapter change for `CANDIDATE` and `ORDER_RESULT`. Do not widen the
   list inside the relay; the adapter owns disposition.
3. **Fix one source identity** from the section 3 proposal after approval.
4. **Keep the key on the Runner** and publish only the fingerprint.
5. **Send one bounded batch**, 500 records maximum, 1.5 MB maximum, and stop
   after the first complete receipt. No loop, no retry on ambiguity.
6. **Verify counts** in D1 and keep the Worker route off until a separate
   approval.
7. **Add a retention rule** before the second batch: which table, which window,
   which owner, and how a delete is allowed against the immutability triggers.

## 7. Tests performed

| Check | Result |
| --- | --- |
| `python -m py_compile scripts/operations/runner_source_preflight.py` | pass |
| Preflight on the real file, `-SkipAccountCheck` | exit 0, `status` OK, 9,749 records, 0 deferred tail |
| Preflight on a synthetic file with one malformed complete line | `FRAMING_REJECTED` at byte 18, exit 1 |
| Preflight on a missing file (Python) | `EVENT_FILE_NOT_FOUND`, exit 1 |
| Missing file through the PowerShell wrapper | returns exit 2 before any MT5 call |
| `derive_account_fingerprint.ps1 -NonInteractive` without a key | `FINGERPRINT_KEY_MISSING`, exit 2 |
| Event file unchanged by every read | size 4,008,905, SHA-256 `a68c27e2…b254e2df` before and after |
| Account half of the preflight | not run; the key is not on this machine |
| D1, Worker, Telegram | untouched |

Review findings on the three new files:

- The Python inspector reuses the canonical parser and prints no values. It reads
  the file in 1 MiB chunks, so a growing file is handled like the relay loop.
- The PowerShell wrapper reports the top-level `status` as `OK` even when the
  account block returns an error. The nested `account.status` shows the real
  state, but the top-level value should be made dependent on it. Not changed yet.
- The wrapper starts a second PowerShell process for the fingerprint. This is
  intended isolation, but it means the parent cannot clear a key that the child
  prompted for; the child clears it itself.
- No commit and no push was made.

## 8. Owner decisions needed

1. Sensitive records: accept D1 storage, stop the fields at the source, or approve
   a contract revision.
2. Event coverage: keep the 7-type allow-list and accept no publication and no
   result reply, or approve `CANDIDATE` and `ORDER_RESULT` for projection.
3. Approve or reject the source identity proposal.
4. Approve the key delivery method for the first run, and the key lifetime.
5. Approve the retention rule for raw source evidence.
6. Approve the first bounded batch and the fingerprint value for the Worker.
