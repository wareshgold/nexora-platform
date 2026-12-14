# RUNNER_SOURCE_IDENTITY_AND_PREFLIGHT

Status: evidence report for branch `research/p0-stabilization-20261212`.
Collection was read-only. No Worker route was enabled, no HTTP send ran, no D1
write was made, no reservation or Telegram action ran, and the Runner, MT5 and
every running process were left unchanged. `AUTO_DELIVER` stays `false`.

The real event file was inspected on the Runner host. Values of the MT5 login,
the server name and the event payloads were not printed or copied here.

## 1. The real Runner event file

Path: `F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl`

| Fact | Value |
| --- | --- |
| Size | 4,008,905 bytes |
| Last complete byte offset | 4,008,905 (equal to size) |
| Complete lines | 9,749 |
| Valid JSON object records | 9,749 |
| Invalid or non-object lines | 0 |
| Deferred tail bytes | 0 |
| Ends with a complete line | yes |
| Line endings | 9,749 CRLF, 0 LF-only |
| Line length | min 125, max 719, mean 411.21 bytes |
| NUL bytes | none |
| Byte ranges contiguous from 0 | yes |
| Whole-file SHA-256 | `a68c27e27c6308b972c10876ae328512986a2f15a3b40d9605a6a237b254e2df` |
| File identity (volume, file index) | `16881425802009190239`, `281474976899862` |
| Last write (UTC) | 2026-12-11T19:33:06Z |
| First event (UTC) | 2026-11-03T06:16:40Z |
| Last event (UTC) | 2026-12-11T19:33:06Z |
| Symbols | `XAUUSD.ecn` only |
| Records with a `signal_id` | 5,520 |
| Distinct `signal_id` values | 711 |

Framing was checked with the canonical parser `parse_jsonl_chunk` from
`scripts/reporting/v31_runner_jsonl_relay_core.py`, chunk by chunk at 1 MiB. Every
complete line parsed as one JSON object, the running offsets stayed contiguous,
and no tail was deferred.

Append-only is proven from the writer, not only from the file. In
`run_sp2l_author_replica_multi_symbol_forward_test.py`, `log_event()` opens the
event file with mode `"a"`, writes one compact JSON object per call plus `"\n"`,
and closes it. So the file is append-only one object per line, and a crash can
only leave one incomplete last line, which the parser defers.

Record independence: each line is a full standalone JSON object with its own
`ts_utc`, `event` and payload fields. There is no wrapper array, no shared head
and no cross-line state. A record can be read, hashed and sent alone.

Event type counts:

| Event | Count |
| --- | --- |
| PENDING_ORDER_LIFECYCLE | 1,335 |
| TRAIL_DEFERRED | 1,037 |
| TELEGRAM_DEAL_LIFECYCLE | 1,021 |
| TELEGRAM_SIGNAL_RETRY | 928 |
| POSITION_LIFECYCLE | 813 |
| CANDIDATE, ORDER_ATTEMPT, ORDER_RESULT, SESSION_GATE | 715 each |
| TELEGRAM_SIGNAL | 530 |
| TRAIL_UPDATE | 447 |
| MT5_DEAL_HISTORY_QUERY_FAILED | 315 |
| EXECUTION_BLOCKED | 181 |
| DAILY_SUMMARY | 115 |
| PENDING_ORDER_TTL_SKIPPED | 79 |
| START, STARTUP_BROKER_RECOVERY, START_TELEGRAM | 14 each |
| ENTRY_BLOCKED_ACTIVE_OWN_EXPOSURE | 12 |
| PENDING_ORDER_EXPIRED, TELEGRAM_PENDING_EXPIRED | 11 each |
| TELEGRAM_DEAL_NOTIFICATION_DELIVERED | 8 |
| MT5_LIFECYCLE_QUERY_FAILED | 2 |
| BANNER_ONLY_TELEGRAM, MT5_POSITION_LIFECYCLE_QUERY_FAILED | 1 each |

Stable identifiers: `signal_id` is not unique per record, because one signal
writes several lifecycle records. The per-record key is the byte range plus the
record digest. `signal_id` is the stable correlation key across records.

## 2. Source identity contract, taken from existing code

The three concepts are separate in the current code. No new formula was added.

### 2.1 Stable source identity

- Field: `relay.sourceIdentity`, an opaque string of 1 to 256 characters.
  Source: `db/migrations/0009_runner_source_record_quarantine_receipts.sql`
  (`CHECK (length(source_identity) BETWEEN 1 AND 256)`),
  `src/reporting/d1-atomic-runner-ingest-repository.mjs:90`.
- Scope: every row and receipt is unique on
  `(server_namespace, account_fingerprint, source_identity, byte_start, byte_end)`.
- There is no derivation function for `sourceIdentity` anywhere in the code. The
  caller supplies it; the server only checks length and consistency. Any formula
  would be new and is therefore not canonical.

### 2.2 File identity and file generation

- The server does not store file path, file id or generation. It stores only the
  opaque `source_identity` plus byte ranges.
- The local checkpoint stores the resolved `sourcePath` and the same
  `sourceIdentity` (`make_checkpoint`, `validate_checkpoint`). A path change fails
  with `checkpoint_source_path_mismatch`.
- File generation has no canonical field. Its only current expression is a rule:
  a new file generation must use a new `source_identity`, which starts a new
  cursor at byte 0. If the identity changes under an existing checkpoint,
  `validate_checkpoint` fails with `source_identity_changed`. If consumed bytes
  change under the same identity, `verify_consumed_prefix` fails with
  `consumed_prefix_mutated`.
- The Windows file identity observed above (volume plus file index) is recorded
  as evidence only. It is not part of the contract and must not be registered as
  a canonical value without an explicit decision.

### 2.3 Transfer checkpoint by byte offset and ACK

- `consumedOffset` is the end offset of the last batch with a complete atomic
  ACK. It moves only through `checkpoint_after_atomic_complete_ack`.
- The batch id is `sha256` over `{sourceIdentity, startOffset, endOffset,
  eventSha256[]}`, sorted keys, no spaces. `eventSha256` here is the hash of the
  parsed JSON bytes with the terminator and an optional CR removed.
- The durable receipt binds the exact request body digest from
  `X-NEXORA-Payload-SHA256`, the identity, the framing, the range and all counts.
  A timeout or an incomplete answer stops the relay and leaves the checkpoint.
- The database enforces the same cursor: the first receipt for an identity must
  start at byte 0, and each later receipt must start at the previous `byte_end`.
  Overlapping ranges abort the insert.

## 3. Account match

| Check | Result |
| --- | --- |
| Distinct account server values in the file | 1 |
| That server equals namespace `OtetGroup-MT5` | yes |
| Distinct account login values in the file | 1 |
| Distinct `magic` values | 2 |
| Fingerprint derived | **no** |
| Fingerprint helper status | `FINGERPRINT_KEY_MISSING`, exit 2 |

The file and the Worker config agree on the server namespace. That is proven
without printing the value. The collector account check is **not proven**: the
HMAC key `NEXORA_ACCOUNT_FINGERPRINT_KEY` is not available on this machine, so
the fingerprint cannot be derived and compared with the account that the open
MT5 terminal currently uses.

The MT5 terminal process `terminal64` is running (PID 3660). That shows only
that a terminal is up, not which account it uses.

## 4. One PowerShell command for the Runner host

PowerShell 5.1, one line. It prompts for the key with hidden input when
`NEXORA_ACCOUNT_FINGERPRINT_KEY` is not set. It prints one JSON object.

```powershell
Set-Location 'F:\NEXORA\nexora-platform-p0-stabilization-20261212'; powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\operations\runner_source_preflight.ps1 -EventFile 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl' -ExpectedServerNamespace 'OtetGroup-MT5'
```

What it does:

1. Opens the event file read-only and runs `runner_source_preflight.py`, which
   calls the canonical `parse_jsonl_chunk`. It reports counts, offsets, digests,
   file identity, event type names and the count of records that carry account
   fields. It prints no event value and writes no file.
2. Calls `derive_account_fingerprint.ps1`, which calls only `mt5.initialize()`
   and `mt5.account_info()` and then `mt5.shutdown()`. It reports the fingerprint
   and whether the terminal server matches the expected namespace. It prints no
   login and no server name.
3. Prints `dryRunOnly: true`, `workerRouteEnabled: false`, `d1Writes: 0`,
   `mt5OrdersSent: 0`.

It sends no order, opens no position, reads no history, does not restart MT5, the
Runner or any process, and does not contact the Worker, D1 or Telegram.

Tested on this machine with `-SkipAccountCheck`: exit 0, file check `OK`. The
account half was not run, because the key is missing.

## 5. What is proven and what is not

Proven:

- The real file is valid JSONL: 9,749 complete CRLF records, 0 invalid lines.
- Each record is an independent JSON object.
- The file is written append-only, one object per line, and ends on a line
  boundary.
- The size and the last byte offset are 4,008,905.
- The file uses one symbol and one account server, and that server matches
  `OtetGroup-MT5`.
- The source identity contract has no canonical file-generation formula.

Not proven, needs the Runner host command:

- The account fingerprint and therefore the collector/Worker account match.
- The terminal server matches the expected namespace at run time.
- The file is a live target while the Runner is writing. The file is idle since
  2026-12-11, so a live append has not been observed.

## 6. Risks to decide before any ingest

1. **Account fields inside raw bytes.** 18 records carry `account_login`,
   `account_server` or `account_identity` (14 `START`, 4
   `STARTUP_BROKER_RECOVERY`). The atomic contract stores raw record bytes in
   `runner_source_record_evidence` unchanged. Those records would therefore put
   the MT5 login into D1. The ranges must be contiguous, so these records cannot
   be skipped inside a batch. Decide first: accept this, or change the source to
   stop writing those fields, or start the cursor after the last such record and
   document the skipped prefix. Any choice is an owner decision, not a code
   change to make silently.
2. **Quarantined event types.** The server accepts 7 of the 25 event types
   (4,979 records). The other 4,770 records are stored and quarantined, which is
   by contract but changes what the sweep can see.
3. **Source identity value.** The value is still a free choice. It must be fixed
   once and never reused for another file generation.
4. **File generation on restart.** The Runner keeps `restart-snapshots` and
   `archive` next to the live file. If the file is rotated or replaced, a new
   `source_identity` is required, or ingestion stops with `source_identity_changed`.

## 7. Stop point

Worker route: off.
HTTP sender: not run.
D1 writes: none.
Reservation and Telegram: not run.
`RESULT_REPLY_AUTO_DELIVER`: `false`.

New files in this branch (not committed):

- `scripts/operations/runner_source_preflight.py`
- `scripts/operations/runner_source_preflight.ps1`
- this report.
