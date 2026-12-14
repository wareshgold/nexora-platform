# RUNNER_INGESTION_CONTRACT_RESOLUTION

Status: read-only design resolution for branch `research/p0-stabilization-20261212`
at HEAD `109909b`.

No D1 write, no migration, no Worker route activation, no deploy, no HTTP
ingestion, no reservation, no Telegram delivery, no Runner or MT5 change, no
event file change. `AUTO_DELIVER` stays `false`. `develop` and `main` are
untouched. Nothing is committed or pushed.

Source file (read only):
`F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl`

Size 4,008,905 bytes, 9,749 records, 9,749 CRLF terminators, SHA-256
`a68c27e2…b254e2df`. No login, server value, account identity, order ticket or
payload value appears in this document.

---

## 1. Evidence base and exact references

### 1.1 What was measured

Every number in this document comes from one read-only pass over the real event
file, plus one read-only run of the existing adapter on that file:

| Check | Result |
| --- | --- |
| `python` JSONL read of the file | 9,749 records, 0 invalid lines, 0 empty lines |
| timestamp order | 0 descending `ts_utc` transitions (strictly non-decreasing) |
| first record | `STARTUP_BROKER_RECOVERY`, `2026-11-03T06:16:40.662569+00:00`, no `account_identity` field |
| second record | `START` at `2026-11-03T06:16:40.674089+00:00` |
| last record | `TELEGRAM_DEAL_LIFECYCLE`, `2026-12-11T19:33:06.180769+00:00` |
| `ts_utc` format | ISO-8601 with microsecond fraction and `+00:00` offset, never `Z` |
| `version` | one value across the file: `SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101` |
| adapter on the real file | `received 9749`, `relevant 711`, `ignored 8319`, `0` malformed lines |
| adapter result | 525 `ORDER_ACCEPTED_SIGNAL_CANDIDATE`, 181 `ORDER_NOT_ACCEPTED`, 4 `DUPLICATE_CANDIDATE_EVENTS`, 1 `TRACKED_BROKER_ORDER_TICKET_MISSING` |
| event file unchanged | same size and same SHA-256 before and after every read |

### 1.2 Source references

| Concern | File and place |
| --- | --- |
| Writer entry point | `scripts/run_sp2l_author_replica_multi_symbol_forward_test.py:297` (`log_event`), `:1284` (`seen_trigger = state["seen"]`), `:1339` (trigger key), `:1359` (`CANDIDATE`), `:1362` (order submit), `:1376` (`ORDER_RESULT`), `:1377-1386` (`TELEGRAM_SIGNAL`) |
| V3.1 wrapper | `scripts/run_sp2l_v3_1_xauusd_forward_test.py:88-91` (event file, state file, session gate, rates lookback) |
| Event append | `log_event` opens the file with mode `a`, writes `json.dumps(payload, separators=(",", ":")) + "\n"`, so one compact object per line and no rewrite |
| Restart recovery | `reconcile_state_from_events` (`run_sp2l_author_replica_multi_symbol_forward_test.py:490`) reads the whole file on start and rebuilds candidate profiles and successful orders |
| Lifecycle allow-list | `src/reporting/runner-lifecycle-event-adapter.mjs:8-16` (`SUPPORTED_EVENTS`, 7 types) |
| Signal adapter | `src/signals/v31-runner-signal-adapter.mjs:106-108` (only `CANDIDATE` and `ORDER_RESULT`), `:60-96` (validation) |
| Atomic repository | `src/reporting/d1-atomic-runner-ingest-repository.mjs` — byte continuity, digest, re-parse, disposition, and the receipt insert |
| Atomic route | `src/reporting/atomic-runner-ingestion-admin-route.mjs` (permission `reporting:runner_source:ingest`, 2 MiB, `X-NEXORA-Payload-SHA256`) |
| Atomic service | `src/reporting/atomic-runner-ingestion-service.mjs` (`sameReceipt`) |
| Relay core | `scripts/reporting/v31_runner_jsonl_relay_core.py` (`parse_jsonl_chunk`, `build_atomic_batch_payload`, `acknowledgement_is_complete`, `checkpoint_after_atomic_complete_ack`) |
| Storage schema | `db/migrations/0008_runner_lifecycle_event_evidence.sql`, `db/migrations/0009_runner_source_record_quarantine_receipts.sql`, `db/migrations/0012_runner_ingest_projection_batch_staging.sql` |
| Publication | `src/signals/runner-signal-publication.mjs`, `src/signals/d1-signal-outbox-repository.mjs` (`reserveSignal`) |
| Result reply | `src/signals/runner-result-reply-source.mjs`, `src/signals/result-reply-sweep.mjs`, `src/signals/verified-result-reply-reservation.mjs` |
| Worker schedule | `src/diagnostics/result-reply-worker.mjs` (`runResultReplySweep`) |
| Fingerprint contract | `scripts/reporting/collect_mt5_history_readonly.py` (`_resolve_account_fingerprint`) |

### 1.3 Source-side facts that the contract depends on

1. The file is append-only. No rotation, rename, truncate or delete exists in
   the runner scripts. One file is one generation.
2. `log_event` prepends `ts_utc` and nothing else. The relay and the Worker
   never see a field the writer did not put there.
3. `trigger_key` is `"{symbol}:{trigger_time}:{direction}"` and is reused as
   `signal_id`. It is not unique per order.
4. `seen_trigger[symbol]` holds one key per symbol and is replaced when a
   different trigger arrives. `find_latest_candidate` can return an older
   trigger again, so the same `signal_id` can be emitted twice with different
   levels. Section 4.7 gives the four measured cases.
5. The source file contains no fingerprint and no run UUID. `START` carries
   `account_login` and `account_server`; `STARTUP_BROKER_RECOVERY` carries
   `account_identity`, a 22-character alphabetic string with no colon.

---

## 2. Sensitive raw-record handling

Facts that limit every option:

- `runner_source_record_evidence.raw_record_bytes` is `BLOB NOT NULL` with
  `length(raw_record_bytes) = byte_end - byte_start`, and the repository
  re-parses those exact bytes as JSON and requires the parsed object to equal
  the `event` the relay sent.
- The table has `BEFORE UPDATE` and `BEFORE DELETE` triggers that abort.
- Byte ranges must start at 0, be contiguous, and leave no gap. The 18 account
  records sit at records 1 to 9,749, so no contiguous prefix can skip them.
- `runner_source_record_conflicts.incoming_raw_record_bytes` stores a second
  copy of incoming bytes on a range conflict.
- 4,770 of 9,749 records are already quarantined, so quarantine is not a
  privacy control: it changes `disposition` only.

Option definitions:

- **A. Source-side prevention.** The Runner stops writing `account_login`,
  `account_server`, `account_identity`, `account_trade_mode` and
  `account_inventory`, and starts a new file generation.
- **B. Application-level encryption of raw bytes before D1.**
- **C. Revised raw-evidence storage contract**, for example a mandatory digest
  plus optional bytes, or a per-event-type byte policy, recorded as a new
  contract version next to the current one.

### 2.1 Comparison

| Criterion | A. Source-side prevention | B. Encryption of raw bytes | C. Revised storage contract |
| --- | --- | --- | --- |
| Byte-range integrity | Unchanged. New file is a new stream from byte 0. Old ranges are never written. | Broken unless a separate ciphertext column is added. `raw_record_bytes` must equal `byte_end - byte_start`, and ciphertext is longer than the plaintext line. Storing ciphertext in that column makes the repository parse fail with `malformed_complete_jsonl_record`. | Preserved by design: `byte_start`/`byte_end` keep their meaning, and the digest keeps its meaning. Only the byte payload becomes conditional. |
| SHA-256 integrity | Unchanged: `raw_record_sha256` stays SHA-256 over the exact line bytes. | The digest must stay over plaintext bytes to keep `deterministic_batch_id` and `eventSha256` stable, so the server must hash decrypted bytes. That moves the digest computation behind the key and makes the receipt unverifiable without the key. | Unchanged for the digest. A new `raw_record_storage` column states whether bytes are present, so the digest alone remains the integrity proof. |
| Checkpoint and atomic ACK | Unchanged. `batchId`, counters and receipt rules are untouched. New generation means a new `source_identity` and a first batch at offset 0. | `acknowledgement_is_complete` is unaffected, but any lost or rotated key makes stored rows unreadable while the receipt still says `complete`. A batch can be committed and useless at the same time. | Receipt counters and `sameReceipt` must change: today `sourceRecordsInserted + sourceRecordsDuplicated == sourceReceived`, and a "digest only" row still counts as inserted, so counters can stay valid. `atomic_acknowledgement_is_complete` needs no new field, but the reconciliation trigger `runner_ingest_batch_receipt_reconcile` must accept rows without bytes. |
| Replay and recovery | Old file is simply not ingested. Restart of the Runner appends to the old file, so the two generations need two identities. | Replay needs the key. After key loss the bytes cannot be compared, so conflict detection falls back to digests only, and an `incoming_raw_record_bytes` conflict copy is unreadable ciphertext. | Replay still works from digests and offsets. Byte-level re-verification of old rows becomes impossible if bytes were never stored. |
| Key management and retention | No key. No new secret. | A new key class is required, held by the Worker (to decrypt on read) and by any auditor. Key in Worker env means the key lives in the same trust zone as the ciphertext, which weakens the point of encryption. Rotation without re-encryption needs a key id per row. Deletion by key destruction only works if no plaintext copy exists in backups, the conflicts table, or Wrangler build logs. | No key. Retention becomes a documented policy per `event_type` and per `disposition`, enforceable at write time. |
| Impact on existing historical records | None. No row exists today, so nothing is orphaned. | None today, but the first batch would create rows that a later contract change cannot fix, because UPDATE and DELETE are blocked. | None today. A version column lets old and new rows coexist. |
| Required migration | No storage migration. A new `source_identity` value only. | New column or table, new version column, new Worker secret, and a change to `D1AtomicRunnerIngestRepository.ingest`, the route, and the relay envelope. High risk on an immutable table. | New columns with defaults, a relaxed `CHECK` on `raw_record_bytes`, a relaxed receipt trigger, and a route/contract version. Medium risk; must be written before the first batch, not after. |
| Rollback | Revert the Runner change. Fields return; new file generation already issued keeps its identity. | Rollback means dropping a table that holds the only evidence copy. Effectively irreversible. | Rollback keeps version 1 rows readable and stops writing version 2. Reversible. |
| Cost of no decision | The 18 records enter D1 with the login inside an immutable BLOB. | | |

### 2.2 What must not happen

No record is silently redacted, dropped, re-serialized or reordered. The
repository rejects any batch whose parsed event does not match the sent bytes,
and any rewrite changes `raw_record_sha256` and `batchId`. A redaction step
therefore is a contract change (option C), not an ingest-time filter.

### 2.3 Consequence for the first batch

If no option is approved, the first batch still ingests the 18 account records
and stores the login in an immutable table, a conflict copy, and every backup
taken afterwards. Option A avoids it, but needs a Runner change that the current
restriction forbids. Option C is the only option that can be decided inside this
repository without touching the Runner. Section 9 makes this a go/no-go item.

---

## 3. CANDIDATE / ORDER_RESULT end-to-end trace

### 3.1 Generation at the source

`run_sp2l_author_replica_multi_symbol_forward_test.py:1359` and `:1376`:

```
CANDIDATE     = {"ts_utc", "event", "symbol", "signal_id", "candidate",
                 "pip_size", "pip_method", "f13_2x", "execution_semantics"}
ORDER_RESULT  = {"ts_utc", "event", "symbol", "signal_id", "result",
                 "tracked_order", "tracked_deal", "demo_only", "success"}
```

Measured against the real file: both key sets are exactly these, 715 times each,
with no missing and no extra top-level key.

`ORDER_ATTEMPT` (`:1361`) sits between them. It is written before the order call
and carries `direction, entry, sl, tp, volume, bid, ask, magic, canonical`.

`CANDIDATE.candidate` has exactly 10 keys, 715 times each:

| Field | Type | Present | Validation in the adapter |
| --- | --- | --- | --- |
| `direction` | string `BUY`/`SELL` | 715 | must be one of the two |
| `trigger_time` | integer epoch seconds | 715 | safe integer, `> 0` |
| `theoretical_entry` | number | 715 | finite, `> 0` |
| `sl` | number | 715 | finite, `> 0` |
| `tp` | number | 715 | finite, `> 0` |
| `risk` | number | 715 | finite, `> 0` |
| `volume` | number | 715 | finite, `> 0` |
| `symbol` | string | 715 | must equal `event.symbol` |
| `signal_id` | string | 715 | must equal `event.signal_id` |
| `secondary_entry_2x` | number | 715 | optional for the adapter; only copied into `f13_2x` |

`f13_2x` has exactly `status, secondary_entry, formula, execution` (715 each) and
is not read by any NEXORA module. `pip_size` (`0.01`) and `pip_method`
(`POINT_FOR_NON_FX_DIGITS`) are also not read; NEXORA uses
`XAUUSD_PIP_CONVENTION_ID`.

`ORDER_RESULT.result` is an open object. Measured union of keys (715 records):

| Field | Records | Meaning for the adapter |
| --- | --- | --- |
| `ok` | 715 | required `true` |
| `dry_run` | 687 | `false` 686, `true` 1, absent 28 |
| `retcode` | 555 | 10009 (done) 533, 10015 (invalid price) 21, absent 161 |
| `order` | 554 | must equal `tracked_order` when present |
| `deal` | 554 | not read |
| `comment` | 554 | not read |
| `order_mode` | 686 | not read |
| `verification` | 554 | not read |
| `reason` | 158 | `LIMIT_ENTRY_NOT_PLACEABLE_AT_CURRENT_MARKET` 132, `MAX_OPEN_POSITIONS` 13, `OWN_POSITION_ACTIVE` 6, `OWN_PENDING_ORDER_ACTIVE` 6, `ALLOW_REAL_EXECUTION!=true` 1 |
| `observed_market_price`, `signal_entry` | 132 | not read |
| `active_exposure` | 13 | not read |
| `error` | 3 | exception text from the writer |
| `order_tickets`, `position_tickets` | 12 | not read |
| `request` | 1 | not read |

Top-level outcome distribution: `success` true 534 / false 181; `demo_only`
true 715; `tracked_order` integer 533 / null 182. One record has `success: true`
with `tracked_order: null` and `result` keys `dry_run, ok, reason, request,
retcode`; it is the single dry-run attempt, and the adapter quarantines it as
`TRACKED_BROKER_ORDER_TICKET_MISSING`.

### 3.2 Adapter and relay

The relay (`v31_runner_jsonl_relay_core.py`) never inspects event type. It frames
lines byte-exact, hashes each line, builds `batchId` from
`{sourceIdentity, startOffset, endOffset, eventSha256[]}`, and base64-encodes
each full line. Both types therefore travel unchanged, and the byte and digest
rules apply to them exactly as to any other type.

The Worker decides disposition in `runner-lifecycle-event-adapter.mjs`, whose
allow-list holds only the 7 lifecycle types. `CANDIDATE` and `ORDER_RESULT` fall
to `UNSUPPORTED_EVENT_TYPE` and are stored and quarantined. That is the current
blocker, measured in section 2 of `RUNNER_INGESTION_DATA_SAFETY_AUDIT`.

### 3.3 D1 persistence

For an accepted record the repository writes
`runner_lifecycle_event_evidence` with `symbol_name`, `event_type`,
`source_ts_utc`, `signal_id`, `order_ticket`, `position_ticket`, `deal_ticket`,
`event_sha256` and `raw_event_json`. For a quarantined record those identity
columns are `NULL`. Both cases write `runner_source_record_evidence` with the
exact bytes, and only the quarantined case writes
`runner_source_record_quarantine`. All of it, plus the receipt, is one
`db.batch()`.

### 3.4 Signal publication

`publishRunnerSignals` reads every evidence row for the account, orders by
`source_ts_utc, id`, and passes the parsed JSON to
`adaptV31RunnerSignalCandidates`. That adapter:

| Rule | Effect on this file |
| --- | --- |
| group by `signal_id` | 711 groups |
| exactly one `CANDIDATE` | 4 groups have two, so `DUPLICATE_CANDIDATE_EVENTS` |
| exactly one `ORDER_RESULT` | the same 4 groups have two, so the same reason wins |
| candidate field checks | all 715 pass |
| `event.symbol` matches `candidate.symbol` | holds |
| exact XAUUSD symbol | holds (`XAUUSD.ecn`) |
| `execution_semantics == PENDING_LIMIT_RESEARCH` | holds, 715 of 715 |
| `success === true && demo_only === true && result.ok === true` | 534 pass, 181 fail |
| `tracked_order` positive safe integer | 533 pass, 182 fail |
| `result.order === tracked_order` when present | holds in all 554 records that carry both |

Result: 525 publishable, 181 `ORDER_NOT_ACCEPTED`, 4 duplicate-candidate
quarantine, 1 missing-ticket quarantine.

Two contract-level consequences, both measured on the current code:

1. **Publication query limit.** `runner-signal-publication.mjs` sets
   `MAX_EVENTS = 5000` and reads `LIMIT 5001`. Accepting both types raises the
   evidence row count from 4,979 to 6,409, so the query returns 5,001 rows and
   the function returns `QUERY_LIMIT_EXCEEDED` with nothing published. Widening
   the allow-list alone does not make publication work.
2. **Duplicate geometry.** `sourceEventId` is
   `<runnerSignalId>:SIGNAL:v1:<destination>`. If a later `CANDIDATE` for the
   same `signal_id` has different levels and the duplicate rule were "last
   wins", `reserveSignal` would throw `signal_payload_immutable_conflict`
   because the payload digest changed. Any duplicate rule must therefore be
   "first accepted wins, later ones are quarantined", or it must change the
   event identity.

### 3.5 Result reply and outcome classification

`readRunnerResultReplyEvents` needs `CANDIDATE` in evidence to build the price
profile (`buildCandidateProfile` reads `raw.candidate`), then classifies
`TRAIL_UPDATE`, `TRAIL_DEFERRED`, `TRAILING_EXIT`, `RISK_FREE_REACHED`,
`RISK_FREE_FINAL_EXIT` and `RR_REACHED` from a price field. In this file:

| Fact | Count |
| --- | --- |
| records with `result_pips` and `pip_convention_id` | 0 |
| `TRAIL_UPDATE` + `TRAIL_DEFERRED` (accepted types) | 1,484 |
| with `CANDIDATE` quarantined | profile is always `null` |
| therefore | every trailing record ends `RUNNER_RESULT_PIPS_NOT_IN_SOURCE_RECORD` |

The sweep also needs `signal_id` in evidence, which the accepted types do carry,
so it finds signals and classifies none (`NO_RESULT_EVENTS`).

A second, smaller mismatch: `runner-result-reply-source.mjs` accepts the event
types `TRAILING_EXIT`, `RISK_FREE_REACHED`, `RISK_FREE_FINAL_EXIT` and
`RR_REACHED`, but the writer emits none of them in this file. Their absence must
be treated as "not observed", not as "zero results".

### 3.6 Correlation keys, ordering, duplicates

| Question | Answer from source and code |
| --- | --- |
| Correlation key | `signal_id` only. `CANDIDATE`, `ORDER_ATTEMPT`, `ORDER_RESULT` share it. Tickets do not join to it in the opposite direction: no lifecycle event carries a ticket-to-signal map. |
| Ordering assumption | `ts_utc` then `id`. Measured: strictly non-decreasing, no inversion. |
| Duplicate rule today | Reject the whole `signal_id` (`DUPLICATE_CANDIDATE_EVENTS`, same for order results). |
| Duplicate cause | `seen_trigger` keeps one key per symbol and `find_latest_candidate` can return an older trigger again. All four duplicate groups read `CANDIDATE, ORDER_RESULT, CANDIDATE, ORDER_RESULT` with two successful orders, two distinct tickets, the same `sl` and `trigger_time`, and a different `theoretical_entry` and `tp`. They are real second orders at the broker, and the Runner already sent a second Telegram signal for them. |
| Duplicate consequence | 4 signals (0.56%) are lost to publication. They are also the only groups where a first-wins rule would keep a stale entry. |

### 3.7 Sanitized fixtures

Key sets and structure are copied from the real records. All values are
synthetic and all numbers are invented.

```json
{"ts_utc":"2026-01-05T09:15:00.123456+00:00","event":"CANDIDATE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","candidate":{"direction":"BUY","trigger_time":1767604500,"theoretical_entry":3000.5,"sl":2991.25,"risk":9.25,"tp":3037.0,"secondary_entry_2x":2995.875,"symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","volume":0.01},"pip_size":0.01,"pip_method":"POINT_FOR_NON_FX_DIGITS","f13_2x":{"status":"SOURCE_CONFIRMED_RELATION_ONLY","secondary_entry":2995.875,"formula":"Entry + 0.5 * (StopLoss - Entry)","execution":"NOT_EXECUTED_UNRESOLVED_LIFECYCLE"},"execution_semantics":"PENDING_LIMIT_RESEARCH"}
```

```json
{"ts_utc":"2026-01-05T09:15:00.201000+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","result":{"ok":true,"dry_run":false,"retcode":10009,"order":10000001,"deal":0,"comment":"Request executed","order_mode":"PENDING_LIMIT_RESEARCH","verification":{"verified":true,"tolerance":0.02,"checks":{"price":true,"sl":true,"tp":true},"expected":{"price":3000.5,"sl":2991.25,"tp":3037.0},"observed":{"price":3000.5,"sl":2991.25,"tp":3037.0,"source":"ACTIVE_ORDER"},"ticket":10000001}},"tracked_order":10000001,"tracked_deal":null,"demo_only":true,"success":true}
```

```json
{"ts_utc":"2026-01-05T09:16:10.000000+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604560:SELL","result":{"ok":false,"reason":"LIMIT_ENTRY_NOT_PLACEABLE_AT_CURRENT_MARKET","observed_market_price":3010.0,"signal_entry":2995.0,"dry_run":false,"retcode":10015},"tracked_order":null,"tracked_deal":null,"demo_only":true,"success":false}
```

```json
{"ts_utc":"2026-01-05T09:17:00.000000+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604620:BUY","result":{"ok":false,"error":"execute_candidate_exception: TypeError: synthetic"},"tracked_order":null,"tracked_deal":null,"demo_only":true,"success":false}
```

```json
{"ts_utc":"2026-01-05T09:18:00.000000+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604680:BUY","result":{"ok":true,"dry_run":true,"retcode":10009,"reason":"ALLOW_REAL_EXECUTION!=true","request":{"action":"ORDER_SEND"}},"tracked_order":null,"tracked_deal":null,"demo_only":true,"success":true}
```

The last fixture is the measured shape that fails the ticket rule while
`success` is true.

---

## 4. Source identity

Contract facts: `source_identity` is an opaque string of 1 to 256 characters,
supplied by the caller. Uniqueness and the byte cursor are per
`(server_namespace, account_fingerprint, source_identity)`. A new identity starts
at byte 0; the receipt trigger enforces it. Nothing derives or validates the
value.

### 4.1 Options

**A. Timestamp-derived.** `runner:<version>:<compactUtc(firstRecord.ts_utc)>`,
for example `runner:SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101:20261103T061640.662569+0000`.
Note the real source format uses `+00:00`, not `Z`, so the compaction rule must
state how the offset is written.

**B. Persisted random generation UUID**, created once per file generation by the
relay or the writer, stored next to the file, and reused on every restart.
Format `runner:<uuidv4>`.

**C. Another source-confirmed mechanism.** None exists in the writer today. The
closest source-confirmed values are the absolute file path, the single `version`
string, and the restart markers `START` / `STARTUP_BROKER_RECOVERY`. A path-only
identity is source-confirmed but breaks on a move or a host change, and it can
expose a local directory name. A `START`-derived identity would need
`account_login`/`account_server`, which is forbidden.

### 4.2 Comparison

| Criterion | A. Timestamp-derived | B. Persisted UUID | C. Source-confirmed alternative |
| --- | --- | --- | --- |
| Restart stability | Stable: the first record of an append-only file never changes, and all 14 restarts in this file appended to the same file | Stable while the sidecar survives; lost sidecar means a new generation and a cursor reset | File path is stable only on one host; `version` is stable but not per generation |
| File-generation separation | A new file has a new first `ts_utc`; collision only if two files start in the same millisecond | Exact, by construction | `version` does not separate generations (one value today) |
| Copied-prefix collision | A byte-identical prefix keeps the old identity, so a full duplicate file is detected as the same range and deduplicated. A copy that later diverges shares the identity and continues the same cursor, which hides the divergence | A copied file keeps the same UUID, so a diverge case behaves like A | Same as A, plus the path matches on a copy |
| Checkpoint recovery | Works: string identity, cursor at `consumedOffset`, prefix digest guard | Works, with one extra failure mode (missing sidecar) | Works |
| Migration impact | None. Only a value must be chosen and written into the relay config | None for D1. Needs one durable sidecar and a rule to create it exactly once | None for D1 |
| Sensitive content | None (public version and timestamp) | None | Path may contain a local user name |
| Failure mode to reject | Two generations that start in the same millisecond | Two distinct files that share a copied sidecar | Host move |

No option is selected here.

---

## 5. Fingerprint key lifecycle

Contract, unchanged: `HMAC-SHA256(key, server + "\0" + login)`, key at least 32
UTF-8 bytes from `NEXORA_ACCOUNT_FINGERPRINT_KEY`, printed as
`sha256:<64 hex>`. No JavaScript module derives a fingerprint; the Worker only
validates the format. The key therefore never needs to leave the Runner host.

| Phase | Proposal |
| --- | --- |
| Key generation | Once, on the owner's machine, from a cryptographically secure random source, 32 bytes, hex or base64 encoded. Never typed by hand into a file. |
| First-run setup on the Runner | Interactive hidden prompt in one process, as `runner_source_preflight.ps1` and `derive_account_fingerprint.ps1` already do. Then store the same value in Windows Credential Manager as a generic credential for the Runner user. |
| Worker side | The same key is not needed: only the resulting fingerprint goes into `RESULT_REPLY_ACCOUNT_FINGERPRINT` (ignored local config). The key is never sent to Cloudflare. |
| Automated restart | At process start, read the credential into the process environment, use it once, then clear the variable. No key in a `.env`, a `.toml`, a task argument, a log line or a transcript. |
| Backup and recovery | Keep the key in the owner's offline password store. Also record the fingerprint value. A lost key cannot be re-derived; the only recovery is to keep using the existing fingerprint value from that record. |
| Rotation | Not supported by the current schema: `account_fingerprint` is part of every uniqueness rule. A rotation creates a second identity and splits history. Rotation needs a plan with a dual-read window, a new column or a documented re-ingest, and it needs an owner decision. Until then the key must be treated as long-lived. |
| Historical compatibility | Rows keyed by the old fingerprint stay readable and stay separate. Any reader must take the fingerprint as an input, which the current code already does. |

Hard rule for every step: never print, commit, or transmit the key or the login,
and compare only the final fingerprint string.

---

## 6. Unresolved decisions

1. **Sensitive records.** Option A (source change), Option C (storage contract
   change), or accept the 18 records in an immutable table.
2. **Event coverage.** Add `CANDIDATE` and `ORDER_RESULT` to
   `SUPPORTED_EVENTS`, or run with publication and result reply permanently
   empty.
3. **Publication query limit.** Raise `MAX_EVENTS` in
   `runner-signal-publication.mjs` above the accepted row count, or read
   incrementally by cursor.
4. **Duplicate geometry.** First accepted wins with a quarantine reason for the
   rest, or a different event identity per attempt.
5. **Source identity.** Option A, B or C, and the exact compaction rule for the
   timestamp form.
6. **Key delivery and lifetime** for the first run.
7. **Retention rule** for raw evidence, given the immutability triggers.
8. **First batch bounds and the fingerprint value** for the Worker.

No decision above is applied.

---

## 7. Recommended sequence

1. Decide items 1, 2, 4 and 5. Items 1 and 2 block any batch.
2. If item 1 is Option C, write the contract change first, as a new migration and
   a new repository version, and prove it with a local SQLite smoke test.
3. Apply the allow-list change and the duplicate rule together, because either
   one alone produces a half-working path.
4. Fix the publication query limit before the first projection exists.
5. Prove the fingerprint on the Runner host and compare it with the Worker
   variable, then keep the key in Credential Manager.
6. Fix the top-level `status` in `runner_source_preflight.ps1` so it depends on
   `account.status`.
7. Send one bounded batch, stop after the complete receipt, and verify counts.
8. Only then review the reserved reply rows with `AUTO_DELIVER` still `false`.

---

## 8. Synthetic test requirements

Extend the existing tests, do not add a second pipeline:

| Test | File to extend | Assertion |
| --- | --- | --- |
| `CANDIDATE` accepted, `ORDER_RESULT` accepted | `tests/reporting/runner-lifecycle-event-adapter.test.mjs` | both project as accepted, `raw_event_json` byte-equal to the source |
| `CANDIDATE` without `candidate` | `tests/signals/v31-runner-signal-adapter.test.mjs` | `CANDIDATE_PAYLOAD_MISSING`, no publication |
| candidate `signal_id` / `symbol` mismatch | same | `SIGNAL_ID_MISMATCH`, `EXACT_XAUUSD_SYMBOL_REQUIRED` |
| duplicate candidate pair | same | one deterministic reason, no partial publish |
| `success:true` with `tracked_order:null` | same | `TRACKED_BROKER_ORDER_TICKET_MISSING` |
| `result.order != tracked_order` | same | `BROKER_ORDER_TICKET_CONFLICT` |
| accepted row count above 5,000 | `tests/signals/result-reply-pipeline.test.mjs` | publication does not return `QUERY_LIMIT_EXCEEDED` silently |
| same `signal_id` later with new levels | same | payload conflict is impossible or explicitly handled |
| receipt counters with the new coverage | `tests/reporting/d1-atomic-runner-ingest-repository.test.mjs` | `source_accepted + source_quarantined = source_received` |
| replay and one changed byte | `tests/reporting/v31_runner_worker_atomic_e2e.py` | same receipt, then 409, no new rows |
| identity survives restart, changes per generation | relay core test | `validate_checkpoint` rejects a changed identity |
| no sensitive field in any projection | adapter test | accepted payload contains no account field |

All fixtures are synthetic. No real account value and no real ticket enters a
test file.

---

## 9. Go / no-go for the first limited batch

All ten items must be true. Any false item is a no-go.

| # | Criterion |
| --- | --- |
| 1 | Branch is `research/p0-stabilization-20261212`; `develop` and `main` unchanged |
| 2 | Sensitive-record decision approved and written in this document |
| 3 | Event-coverage decision approved; the allow-list change is reviewed and tested |
| 4 | Duplicate-geometry rule approved and covered by a test |
| 5 | Publication query limit is above the accepted row count, or publication is explicitly out of scope for the batch |
| 6 | Source identity chosen; a test proves restart stability and generation separation |
| 7 | Fingerprint derived on the Runner host, byte-identical to `RESULT_REPLY_ACCOUNT_FINGERPRINT`, with no login printed |
| 8 | Batch is at most 500 records and at most 1.5 MB, starting at offset 0 of the chosen identity, with no gap |
| 9 | Checkpoint path is outside the source volume; `AUTO_DELIVER` is `false`; route activation is a separate, reviewed step |
| 10 | Stop rule: one batch, then stop after `complete: true`, `conflicts: 0`, and a matching receipt |

Expected receipt for a 500-record first batch: `sourceReceived 500`,
`sourceAccepted + sourceQuarantined = 500`, `sourceRecordsInserted 500`,
`conflicts 0`. If the batch contains `CANDIDATE` records and the allow-list is
not changed, `sourceQuarantined` will be 500 and publication will still find
nothing.

---

## 10. What this audit did not do

- No D1 contact, no migration, no row written.
- No Worker route enabled, no deploy.
- No HTTP request to the Worker.
- No reservation, no Telegram call, no `AUTO_DELIVER` change.
- No change to the Runner, MT5, the Runner event file, `develop` or `main`.
- No commit and no push. The working tree still holds the four untracked files
  from the previous step plus this document.
