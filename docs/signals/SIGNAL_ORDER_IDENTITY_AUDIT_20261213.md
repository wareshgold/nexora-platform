# SIGNAL_ORDER_IDENTITY_AUDIT

Status: read-only audit of branch `research/p0-stabilization-20261212` at HEAD
`109909b`.

No source-code change, no Runner change, no D1 read or write, no migration, no
deploy, no ingestion, no reservation, no Telegram call. Worker route stays
disabled and `AUTO_DELIVER` stays `false`. `develop` and `main` are untouched.
Nothing is committed or pushed. The Runner event file is unchanged.

This document answers one question with source evidence only: how must several
Runner events and several orders that belong to one signal be represented
without losing valid trading history or breaking the immutable publication
contract.

Source file (read only, not modified):
`F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl`

Size 4,008,905 bytes. SHA-256 before and after this audit:
`a68c27e27c6308b972c10876ae328512986a2f15a3b40d9605a6a237b254e2df`.

---

## 0. Result in one page

The four affected signals are not duplicates of one order. Each is **one
trigger, two `CANDIDATE` emissions and two separate accepted broker orders**.
Both orders are real: two `ORDER_ATTEMPT` records, two `ORDER_RESULT` records,
retcode `10009` on both, two distinct tickets.

Two independent source behaviours produce them:

1. **The trigger candle can still be forming.** `find_first_entry`
   (`run_sp2l_author_replica_multi_symbol_forward_test.py:439-442`) scans to
   the end of the candle array, which includes the current, unclosed M1 bar.
   The first `CANDIDATE` therefore records a provisional low/high. In all four
   cases the second emission moves the entry further in the direction the bar
   can still extend: BUY lower, SELL higher. Same `sl`, so `risk` and `tp`
   change with it.
2. **`seen_trigger` holds one key per symbol.** The guard at `:1340` is
   `seen_trigger.get(symbol) == trigger_key`. A newer trigger replaces the slot
   (`:1378` on success, `:1388` on failure). When the 10-bar window stops
   offering the newer trigger and `find_latest_candidate` returns the older one
   again, the older key no longer matches the slot, so it is re-emitted.

The Runner did not send a second Telegram message for the second order.
Measured: 530 `TELEGRAM_SIGNAL` records, zero signals with more than one. The
source itself treated the re-fire as order activity, not as a new signal.

Consequence for NEXORA: the current contract cannot carry this. `signal_id` is
the only correlation key, and it is not unique per order; `sourceEventId` has no
attempt ordinal; the adapter rejects the whole group when one signal has two
candidates; and the publication query fails closed at 5,001 rows.

---

## 1. The four multi-order cases

### 1.1 How they were found

A read-only pass over all 9,749 records grouped `CANDIDATE` and `ORDER_RESULT`
by `signal_id`. 711 groups. Four groups hold two candidates and two order
results. Every other group holds exactly one of each. No group holds two
candidates with one order result, or one candidate with two order results.

Ticket values below are replaced by `T1`…`T8` in file order. No account login,
server value, account identity or real ticket appears in this document. Price
levels are the real recorded levels, because the geometry change is the point
of the audit.

### 1.2 Case A — `XAUUSD.ecn:1793850720:BUY`, 2026-11-05

| Seq | Line | `ts_utc` | Event | entry | SL | TP | risk | ticket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 420 | 01:52:07.837132 | `CANDIDATE` | 4132.40 | 4125.46 | 4160.16 | 6.94 | — |
| 2 | 422 | 01:52:07.952359 | `ORDER_RESULT` | — | — | — | — | T1 |
| 3 | 437 | 01:57:22.646577 | `CANDIDATE` | 4128.66 | 4125.46 | 4141.46 | 3.20 | — |
| 4 | 439 | 01:57:22.758577 | `ORDER_RESULT` | — | — | — | — | T2 |

Between the pairs, line 430 logged a different signal
(`trigger_time` 1793851020) at 01:57:03, and its order was accepted at line
432. Then at 01:57:22.636 `SESSION_GATE` fires again for the **old** key
1793850720, and the second `CANDIDATE` follows 10 ms later.

`TELEGRAM_SIGNAL` appears once, at line 423, for the first order only.

### 1.3 Case B — `XAUUSD.ecn:1794450060:BUY`, 2026-11-12

| Seq | Line | `ts_utc` | Event | entry | SL | TP | risk | ticket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 2100 | 00:21:14.407640 | `CANDIDATE` | 3982.05 | 3972.47 | 4020.37 | 9.58 | — |
| 2 | 2102 | 00:21:14.534160 | `ORDER_RESULT` | — | — | — | — | T3 |
| 3 | 2119 | 00:40:55.944712 | `CANDIDATE` | 3981.05 | 3972.47 | 4015.37 | 8.58 | — |
| 4 | 2121 | 00:40:56.074853 | `ORDER_RESULT` | — | — | — | — | T4 |

The intervening trigger 1794451200 at 00:40:11 was **rejected**
(`LIMIT_ENTRY_NOT_PLACEABLE_AT_CURRENT_MARKET`, line 2116-2117). This case
matters: a failed order still writes `seen_trigger[symbol] = trigger_key`
(`:1391`), so a rejection also frees the slot and lets an older trigger
re-fire. The guard is not "already ordered"; it is "this exact key was the most
recent one".

### 1.4 Case C — `XAUUSD.ecn:1795645080:BUY`, 2026-11-25

| Seq | Line | `ts_utc` | Event | entry | SL | TP | risk | ticket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 5092 | 20:18:00.869498 | `CANDIDATE` | 3570.97 | 3564.52 | 3596.77 | 6.45 | — |
| 2 | 5094 | 20:18:00.979275 | `ORDER_RESULT` | — | — | — | — | T5 |
| 3 | 5115 | 20:30:19.395549 | `CANDIDATE` | 3569.02 | 3564.52 | 3587.02 | 4.50 | — |
| 4 | 5117 | 20:30:19.511352 | `ORDER_RESULT` | — | — | — | — | T6 |

Here the intervening trigger 1795645800 was accepted at line 5110, and the
re-fire follows 9.4 seconds later.

### 1.5 Case D — `XAUUSD.ecn:1796958900:SELL`, 2026-12-11

| Seq | Line | `ts_utc` | Event | entry | SL | TP | risk | ticket |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 9331 | 01:15:31.990331 | `CANDIDATE` | 3665.22 | 3669.55 | 3647.90 | 4.33 | — |
| 2 | 9333 | 01:15:32.131384 | `ORDER_RESULT` | — | — | — | — | T7 |
| 3 | 9349 | 01:20:52.097176 | `CANDIDATE` | 3666.09 | 3669.55 | 3652.25 | 3.46 | — |
| 4 | 9351 | 01:20:52.231220 | `ORDER_RESULT` | — | — | — | — | T8 |

### 1.6 What the four cases have in common

| Property | Case A | Case B | Case C | Case D |
| --- | --- | --- | --- | --- |
| Sequence | C, O, C, O | C, O, C, O | C, O, C, O | C, O, C, O |
| `trigger_time` in both candidates | same | same | same | same |
| SL in both candidates | same | same | same | same |
| Entry moves | 4132.40 → 4128.66 (lower) | 3982.05 → 3981.05 (lower) | 3570.97 → 3569.02 (lower) | 3665.22 → 3666.09 (higher) |
| Direction of move | deeper for BUY | deeper for BUY | deeper for BUY | deeper for SELL |
| Both `ORDER_RESULT` retcode | 10009 | 10009 | 10009 | 10009 |
| Distinct tickets | yes | yes | yes | yes |
| `ORDER_ATTEMPT` count | 2 | 2 | 2 | 2 |
| `TELEGRAM_SIGNAL` count | 1 | 1 | 1 | 1 |
| Restart between the pairs | no | no | no | no |
| Slot emptied by | accepted order | **rejected** order | accepted order | accepted order |

Measured across the file: 715 `CANDIDATE`, 715 `ORDER_ATTEMPT`, 715
`ORDER_RESULT`, 715 `SESSION_GATE`. The pairing is one-to-one at the source, so
no `ORDER_RESULT` exists without its own attempt record. 533 distinct tickets.
Zero tickets appear under two different `signal_id` values, so a ticket is a
safe order identity, and `signal_id` is not.

### 1.7 Classification of each order

| Question | Answer | Evidence |
| --- | --- | --- |
| Separate execution attempt? | Yes | one `ORDER_ATTEMPT` and one `ORDER_RESULT` per order, `execute_candidate` called once per emission (`:1363`), two distinct tickets |
| Replacement of the first order? | No | no cancel or modify between the pairs; the first order stays live (`PENDING_ORDER_LIFECYCLE` FILLED at line 426 in case A, `PLACED` then `FILLED` at 5096/5100 in case C) |
| Source-defined lifecycle event? | Yes, but only at the execution layer | the only thing that changed is the execution of an older trigger a second time; no new lifecycle event type exists |
| Same geometry? | No | entry and TP differ; SL and `trigger_time` are equal |
| Provisional, then final? | Yes, consistent with all four | the entry always moves in the only direction an unclosed bar can extend (BUY low falls, SELL high rises), and the second value is the one measured minutes later |

The second geometry is not a correction of the first. The first order was
already placed, and in cases A and C already filled, at the provisional entry.
Both legs are valid history.

### 1.8 Sanitized example of one pair

Values are invented; the shape and key order are copied from the real records.

```json
{"ts_utc":"2026-01-05T09:15:07.837132+00:00","event":"CANDIDATE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","candidate":{"direction":"BUY","trigger_time":1767604500,"theoretical_entry":3000.40,"sl":2993.46,"risk":6.94,"tp":3028.16,"secondary_entry_2x":2996.93,"symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","volume":0.01},"pip_size":0.01,"pip_method":"POINT_FOR_NON_FX_DIGITS","f13_2x":{"status":"SOURCE_CONFIRMED_RELATION_ONLY","secondary_entry":2996.93,"formula":"Entry + 0.5 * (StopLoss - Entry)","execution":"NOT_EXECUTED_UNRESOLVED_LIFECYCLE"},"execution_semantics":"PENDING_LIMIT_RESEARCH"}
```

```json
{"ts_utc":"2026-01-05T09:20:22.646577+00:00","event":"CANDIDATE","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","candidate":{"direction":"BUY","trigger_time":1767604500,"theoretical_entry":2996.66,"sl":2993.46,"risk":3.20,"tp":3009.46,"secondary_entry_2x":2995.06,"symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","volume":0.01},"pip_size":0.01,"pip_method":"POINT_FOR_NON_FX_DIGITS","f13_2x":{"status":"SOURCE_CONFIRMED_RELATION_ONLY","secondary_entry":2995.06,"formula":"Entry + 0.5 * (StopLoss - Entry)","execution":"NOT_EXECUTED_UNRESOLVED_LIFECYCLE"},"execution_semantics":"PENDING_LIMIT_RESEARCH"}
```

One order result per candidate, each with its own `tracked_order`:

```json
{"ts_utc":"2026-01-05T09:15:07.952359+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","result":{"ok":true,"dry_run":false,"retcode":10009,"order":10000001,"deal":0,"comment":"Request executed","order_mode":"PENDING_LIMIT_RESEARCH","verification":{"verified":true,"tolerance":0.02,"checks":{"price":true,"sl":true,"tp":true},"expected":{"price":3000.40,"sl":2993.46,"tp":3028.16},"observed":{"price":3000.40,"sl":2993.46,"tp":3028.16,"source":"ACTIVE_ORDER"},"ticket":10000001}},"tracked_order":10000001,"tracked_deal":null,"demo_only":true,"success":true}
```

```json
{"ts_utc":"2026-01-05T09:20:22.758577+00:00","event":"ORDER_RESULT","symbol":"XAUUSD.ecn","signal_id":"XAUUSD.ecn:1767604500:BUY","result":{"ok":true,"dry_run":false,"retcode":10009,"order":10000002,"deal":0,"comment":"Request executed","order_mode":"PENDING_LIMIT_RESEARCH","verification":{"verified":true,"tolerance":0.02,"checks":{"price":true,"sl":true,"tp":true},"expected":{"price":2996.66,"sl":2993.46,"tp":3009.46},"observed":{"price":2996.66,"sl":2993.46,"tp":3009.46,"source":"ACTIVE_ORDER"},"ticket":10000002}},"tracked_order":10000002,"tracked_deal":null,"demo_only":true,"success":true}
```

---

## 2. Identity model

### 2.1 The identifiers, as the source and the schema define them

| Identifier | Definition | Where it is made | Enforced uniqueness | Measured |
| --- | --- | --- | --- | --- |
| `signal_id` | `"{symbol}:{trigger_time}:{direction}"` | `:1339`, copied to `candidate.signal_id` | none. It is a `TEXT` column with a non-unique index (`0008` line 22) | 711 values, 715 emissions, 4 values twice |
| `sourceEventId` | `"<signal_id>:SIGNAL:v1:<destination>"` | `runner-signal-publication.mjs:143` | `UNIQUE(source_system, source_version, source_event_id)` (`0004` line 17) | unique per signal **per destination**, not per order |
| `payload_sha256` | SHA-256 over `JSON.stringify(payload)` | `d1-signal-outbox-repository.mjs:88` | not unique; compared on read | one per event |
| idempotency key | `"nexora-delivery-v1:" + sha256([system, version, sourceEventId, destination])` | `delivery-idempotency-key.mjs:59` | `UNIQUE` (`0004` line 26), fixed length 83 | one per delivery |
| `order_ticket` | `rawEvent.order`, **not** `tracked_order` | `d1-atomic-runner-ingest-repository.mjs:156` | `CHECK (> 0)`; indexed, not unique (`0008` line 24) | null for every `ORDER_RESULT` |
| `position_ticket` | `rawEvent.position ?? rawEvent.position_id` | same file, line 157 | same | null for `CANDIDATE` and `ORDER_RESULT` |
| `deal_ticket` | `rawEvent.deal` | same file, line 158 | same | null for `CANDIDATE` and `ORDER_RESULT` |
| `event_sha256` | SHA-256 over the exact source line | relay `parse_jsonl_chunk` | `UNIQUE(server_namespace, account_fingerprint, event_sha256)` (`0008` line 18) | 9,749 distinct |
| `batch_id` | derived from `{source_identity, byte_start, byte_end, event_sha256[]}` | relay `build_atomic_batch_payload` | `UNIQUE(batch_id, incoming_payload_sha256)` (`0009` line 94) | one per batch, never per event |
| `signal_publication_events.id` | `crypto.randomUUID()` | repository line 86 | `PRIMARY KEY` | one per `sourceEventId` |

### 2.2 Two identity defects that the four cases expose

**Defect 1 — the accepted order ticket is never projected.**

`ORDER_RESULT` carries the broker ticket in `tracked_order`. The evidence
projection reads `parsedLine.order` (repository line 156). `ORDER_RESULT.result`
does carry `order`, but only inside the nested `result` object, and the
projection does not look there. So even after `ORDER_RESULT` is added to
`SUPPORTED_EVENTS`, its `order_ticket` column is `NULL`, and the only join from
publication to broker order is `raw_event_json`.

Options that change nothing in the schema: read `tracked_order ?? result.order`,
or accept the column as null for this event type and rely on `raw_event_json`.
That is a decision, not a fact, so it is listed in section 6.

**Defect 2 — `sourceEventId` has no attempt dimension.**

`reserveSignal` is immutable per `sourceEventId` (`0004` line 17) and the
payload digest is checked on every later call (`d1-signal-outbox-repository.mjs`
line 123). Two accepted orders for one `signal_id` therefore map to one
`sourceEventId` per destination, and the second geometry cannot be written:

- "first accepted wins" → the published levels are the **provisional** ones,
  and the second real order has no publication record at all;
- "last wins" → `signal_payload_immutable_conflict`, thrown after a successful
  insert, so the caller sees an error and the first payload stays.

There is no third outcome under the current key.

### 2.3 Relationship diagram

```
 one execution cluster (as the source writes it)

 signal_id = "<symbol>:<trigger_time>:<direction>"
      |
      |  1..n   (n = 1 or 2 measured)
      +--> CANDIDATE ----------- candidate.{entry,sl,tp,risk,volume}
      |        |                 same signal_id, geometry may differ
      |        | 1..1
      |        +--> ORDER_ATTEMPT ---- direction, entry, sl, tp, bid, ask, magic
      |                 | 1..1
      |                 +--> ORDER_RESULT ---- tracked_order T, success, retcode
      |                          | 1..1 (when accepted)
      |                          +--> broker order T  [ticket identity]
      |                                   |
      |                                   | by ticket, in the broker log
      |                                   +--> PENDING_ORDER_LIFECYCLE (order, position_id)
      |                                            |
      |                                            +--> POSITION_LIFECYCLE (position)
      |                                                     |
      |                                                     +--> TRAIL_UPDATE / TRAIL_DEFERRED (position)
      |                                                     |
      |                                                     +--> TELEGRAM_DEAL_LIFECYCLE
      |                                                          (deal, order, position, signal_id)
      |
      +--> SESSION_GATE (per emission)
      +--> EXECUTION_BLOCKED (per rejected emission)
      +--> TELEGRAM_SIGNAL (only the first accepted order of the key)

 The reverse edge signal_id <- position exists only through
 TELEGRAM_DEAL_LIFECYCLE, where the writer reads state["signal_orders"][order].
 TRAIL_UPDATE and TRAIL_DEFERRED carry position only: no order, no signal_id.

 Publication side

 signal_id --(publication)--> sourceEventId = signal_id + ":SIGNAL:v1:" + dest
                                        |
                                        +--> signal_publication_events (immutable, payload digest)
                                                    |
                                                    +--> deliveries (one per destination)
                                                                |
                                                                +--> Telegram message id
                                                                        |
                                                                        +--> reply sourceEventId
                                                                             signal_id + ":SIGNAL:v1:" + dest
                                                                             + ":RESULT:v1:" + dest + ":" + kind [ + ":TPn" ]
```

### 2.4 Uniqueness matrix

`U` = unique, `N` = not unique, `P` = unique per parent.

| Key | Scope | Rule | Safe to use as an order identity? |
| --- | --- | --- | --- |
| `signal_id` | account | N (4 measured collisions) | **No** |
| `(signal_id, CANDIDATE emission order)` | account | P | Yes, but there is no stored ordinal |
| `tracked_order` | account | U (533 distinct, 0 shared) | **Yes** |
| `order` inside `ORDER_RESULT.result` | account | U where present (554 records) | Yes, equals `tracked_order` in all 554 |
| `position` / `position_id` | account | U per position, created after fill | Yes, but only after fill |
| `deal` | account | U | Yes |
| `event_sha256` | account | U | Yes, per event |
| `(server_namespace, account_fingerprint, signal_id)` | account | N | **No** |
| `sourceEventId` | global | U | Only if the model adds an attempt ordinal |
| idempotency key | global | U | Derived; follows `sourceEventId` |
| `batch_id` | account | U | No: batch, not order |
| `signal_publication_events.id` | global | U | Yes, but generated after the fact |

---

## 3. Publication contract, end to end

### 3.1 The path of one Runner event

| Stage | Code | What it decides |
| --- | --- | --- |
| 1. Source write | `run_sp2l_author_replica_multi_symbol_forward_test.py:1359-1386` | emits `CANDIDATE`, `ORDER_ATTEMPT`, `ORDER_RESULT`, `TELEGRAM_SIGNAL` |
| 2. Relay framing | `scripts/reporting/v31_runner_jsonl_relay_core.py` | byte-exact lines, per-line digest, `batchId`, 500-record and 1.5 MB bounds. No event-type logic |
| 3. Route | `src/reporting/atomic-runner-ingestion-admin-route.mjs` | permission `reporting:runner_source:ingest`, 2 MiB body, payload digest header |
| 4. Atomic ingest | `src/reporting/d1-atomic-runner-ingest-repository.mjs:153-205` | projects identity columns, writes raw bytes, then evidence |
| 5. Disposition | `adaptRunnerLifecycleEvents`, allow-list at `runner-lifecycle-event-adapter.mjs:8-16` | 7 types accepted; `CANDIDATE` and `ORDER_RESULT` → `UNSUPPORTED_EVENT_TYPE`, stored raw and quarantined |
| 6. Publication | `publishRunnerSignals` | reads up to 5,001 rows, adapts, reserves one event per destination |
| 7. Delivery | Outbox claim / `markSent` | one Telegram message per destination, never repeated |
| 8. Result reply | `sweepResultReplies` → `readRunnerResultReplyEvents` → `reserveResultReplies` | one reply event per destination per resolved outcome |
| 9. Final outcome | `resolveBestSignalOutcomes` + `evaluateSignalPublicationFilter` | VIP all, public TP1 or higher |

### 3.2 Publication failure map

Each row is a place where the four cases are lost or misrepresented.

| # | Place | Condition | Result | Where |
| --- | --- | --- | --- | --- |
| F1 | Allow-list | event type not in the 7 | `CANDIDATE`/`ORDER_RESULT` quarantined, all identity columns null | `runner-lifecycle-event-adapter.mjs:112` |
| F2 | Ticket projection | `ORDER_RESULT` accepted | `order_ticket` is null because the reader looks at `order`, not `tracked_order` | `d1-atomic-runner-ingest-repository.mjs:156` |
| F3 | Query bound | more than 5,000 evidence rows | `QUERY_LIMIT_EXCEEDED`, **nothing** published, not just the excess | `runner-signal-publication.mjs:85-89` |
| F4 | Grouping | 2 candidates for one `signal_id` | whole signal rejected, reason `DUPLICATE_CANDIDATE_EVENTS`; the second order is also rejected by the same branch | `v31-runner-signal-adapter.mjs:124` |
| F5 | Grouping | 2 order results for one `signal_id` | `DUPLICATE_ORDER_RESULT_EVENTS`, whole signal rejected | same file, line 140 |
| F6 | Event identity | 2 accepted orders, first-wins | second order has no publication record; the published geometry is the provisional one | `runner-signal-publication.mjs:143` |
| F7 | Immutable payload | 2 accepted orders, last-wins | `signal_payload_immutable_conflict` thrown after the insert | `d1-signal-outbox-repository.mjs:123` |
| F8 | Cross-destination atomicity | one destination reserves, the next throws | `published` holds a partial set; the catch continues to the next destination | `runner-signal-publication.mjs:143-171` |
| F9 | Result profile | 2 candidates for one `signal_id` | profile is the **first** candidate seen (map `first wins`), so reply pips are computed from the provisional entry | `runner-result-reply-source.mjs:214-220` |
| F10 | Outcome merge | both orders produce trailing evidence for one `signal_id` | the two orders merge into one outcome; different pips at the same RR level become `AMBIGUOUS` with no note of which order produced what | `signal-best-outcome-resolver.mjs:70-83` |
| F11 | Sweep bound | more than 200 distinct `signal_id` values | `SWEEP_LIMIT_EXCEEDED`, no replies | `result-reply-sweep.mjs:16,55` |
| F12 | Reply bound | more than 5,000 rows for the linked signals | `QUERY_LIMIT_EXCEEDED`, no replies | `runner-result-reply-source.mjs:198-206` |

Measured today, with the current allow-list, F1 alone means publication finds
0 accepted signals for this account. F2 is latent until F1 is resolved.

### 3.3 The notification mismatch

The source sent one `TELEGRAM_SIGNAL` per `signal_id` (530 records, 0 keys with
more than one) but placed two orders for four keys. So:

- if NEXORA publishes two signals, subscribers see a trade the Runner never
  announced;
- if NEXORA publishes one, one real order has no published counterpart.

Neither choice is free, and the source does not state which is correct. It is an
owner decision (section 6, D3).

### 3.4 Result-reply consequences, worked through

Case C, position-level evidence: the first order was placed at 3570.97 with SL
3564.52 and filled. Trailing records for that position report pips measured
from the **position's own** entry, but the reply path derives the profile from
`CANDIDATE.theoretical_entry`. With the first candidate the entry is 3570.97;
with the second it is 3569.02. The RR prices move by 1.95, which is 195 points
of gold, or about 19.5 pips under `XAUUSD_PIP_CONVENTION_ID`. A reply that says
"TP1 reached" can therefore be wrong by most of one RR level, depending on
which candidate wins the profile map.

That is not a display problem. It changes the number in the message.

---

## 4. Query limit and pagination

### 4.1 Why `LIMIT 5001`

`MAX_EVENTS = 5000` and `LIMIT ${MAX_EVENTS + 1}` (`runner-signal-publication.mjs`
line 25 and line 85). The extra row is a sentinel: the function can tell
"exactly 5,000" from "more than 5,000" without a second `COUNT(*)` query. When
the sentinel comes back, the function returns `QUERY_LIMIT_EXCEEDED` and
publishes nothing.

The intent is fail-closed. That is correct for an immutable publication path,
because a truncated read would publish a subset and then, on a later run,
publish the remainder in a different order. The cost is that the whole account
stops at 5,001 rows, which is the state the account reaches as soon as
`CANDIDATE` and `ORDER_RESULT` are accepted: 4,979 accepted rows today, 6,409
with the two types.

### 4.2 Is the order deterministic?

`ORDER BY source_ts_utc, id`.

- `source_ts_utc` is not unique. Identical values occur, for example lines
  5108 and 5109 and lines 9340 and 9341.
- The tie-break is `id`, an autoincrement column in insert order.
- Rows cannot be deleted (`runner_lifecycle_event_evidence_no_delete`,
  `0008`), so `id` never moves.
- Text ordering matches chronological ordering only because every value uses a
  fixed-width `+00:00` form. Measured: 0 values end in `Z`, 0 descending
  transitions.

So the pair `(source_ts_utc, id)` is a total order that is stable across runs.
Keyset pagination on that pair is deterministic. `OFFSET` pagination is not,
because a concurrent ingest inserts rows before the offset window.

### 4.3 Does pagination interact safely with reservations and retries?

Reservations are idempotent, so re-reading a page is safe at the reservation
layer:

- `INSERT OR IGNORE` on `signal_publication_events` keyed by
  `(system, version, source_event_id)`;
- digest equality check after the insert;
- `INSERT OR IGNORE` on deliveries keyed by `(signal_id, destination_key)` and
  by the idempotency key.

Repeating a page returns the same rows and the same delivery states.

But a **row** page is not a safe unit for the adapter. `adaptV31RunnerSignalCandidates`
decides per `signal_id`, and its duplicate rule needs every row of that signal.
If page 1 holds the first `CANDIDATE` and page 2 holds the second:

1. page 1 sees one candidate, one order result, and publishes the provisional
   geometry;
2. page 2 sees two candidates, so the signal is `DUPLICATE_CANDIDATE_EVENTS`;
3. the signal is published **and** quarantined at the same time, depending on
   the page that ran first.

With a "first accepted wins" duplicate rule the outcome is stable but silently
wrong for the second order. With a "last wins" rule it is a thrown conflict.

Therefore pagination must be **per signal group, not per row**. A page boundary
must never fall inside one `signal_id`.

### 4.4 Do D1 limits force bounded batches?

Two independent limits apply:

- raw evidence size: 5,000 rows at the measured mean of 411 bytes per line is
  about 2.05 MB of `raw_event_json`, before row overhead. A single query for
  the whole account is already at the edge of a Worker response.
- pubsub and result reply each hold their own 5,000-row guard
  (`runner-result-reply-source.mjs:38` local `MAX_EVENTS`, and
  `d1-runner-lifecycle-event-evidence-repository.mjs:120` for the admin query).

So yes: bounded batches are required for size reasons alone, independent of the
grouping problem. A bound stated per number of **signals** is the only bound
that matches the adapter's unit of decision.

### 4.5 How to avoid skipping or duplicating

Without implementing anything, the requirements that a future change must
satisfy:

1. Order by `signal_id, source_ts_utc, id` so one signal's rows are contiguous.
2. Page by the last `signal_id` of the previous page, with `signal_id > ?`.
   Never split a `signal_id` across pages.
3. Read `LIMIT signals + 1` on a `SELECT DISTINCT signal_id` pass, so the
   sentinel rule keeps working and the count is in signals, not rows.
4. Re-read is safe (idempotent reservations), so a retried page cannot
   duplicate a delivery.
5. Publish a signal only when its whole group was read. A group that is still
   open (an order result not yet ingested) must stay `AWAITING_ORDER_RESULT`,
   which the adapter already returns.

---

## 5. Alternative data models

No model is selected. Each is stated with what it does to the four cases.

### M1 — one publication per `signal_id`, first accepted wins

`sourceEventId` stays `<signal_id>:SIGNAL:v1:<dest>`. Duplicate candidates and
duplicate order results are handled by an explicit first-wins rule with a
recorded reason for the rest.

| Criterion | Result |
| --- | --- |
| Immutable contract | Unchanged |
| History preserved | Partly: the second order exists in evidence, not in publication |
| Published geometry | Provisional (the first emission) |
| Reply correctness | Profile is the first candidate, so it matches the published message but not the second order |
| Schema change | None |
| Source change | None |
| Fails on | A second order that fills at the final level is invisible to subscribers |

### M2 — one publication per accepted order, attempt ordinal in the identity

`sourceEventId = "<signal_id>:SIGNAL:v1:a<n>:<dest>"`, where `n` is the
1-based ordinal of the accepted order for that `signal_id`, taken from the
evidence order.

| Criterion | Result |
| --- | --- |
| Immutable contract | Preserved: each attempt has its own identity and its own payload |
| History preserved | Fully, one message per order |
| Published geometry | Each message matches its own order |
| Reply correctness | Correct per attempt, because the profile can be chosen per attempt |
| Schema change | None; the ordinal is computed from evidence order |
| Source change | None |
| Fails on | Subscribers receive a second signal for the same trigger, which the Runner never announced; requires a message rule to say "second entry for the same setup" |

### M3 — one publication per `signal_id`, attempts as a child list

`sourceEventId` unchanged. The payload gains an `attempts` array with both
order tickets and both geometries, and the rendered message lists both entries.

| Criterion | Result |
| --- | --- |
| Immutable contract | Preserved, but the payload can only be written once, so the event must be published after both orders exist, or the later attempt must be a new event version |
| History preserved | Fully, inside one payload |
| Message count | One, matching the Runner's one `TELEGRAM_SIGNAL` |
| Reply correctness | Needs a per-attempt key to separate two trailing histories |
| Schema change | None, if the array fits the 32,000-character payload limit |
| Fails on | Late arrival: at the moment of the first order, the second does not exist yet; a second event version would need `:SIGNAL:v2:` |

### M4 — publish only a settled geometry

Publish only after the trigger candle closes, so the geometry is final.

| Criterion | Result |
| --- | --- |
| Immutable contract | Preserved |
| History preserved | No: the provisional order is still real and unfilled at publication time |
| Delay | At least one minute from the first order |
| Source change | Required: the Runner must wait for the bar close before `execute_candidate` |
| Fails on | The current restriction forbids any Runner change |

### Comparison

| Criterion | M1 | M2 | M3 | M4 |
| --- | --- | --- | --- | --- |
| Second order visible to subscribers | No | Yes | Yes | No |
| Message count per trigger | 1 | 2 | 1 | 1 |
| Matches the Runner's own notification | Yes | No | Yes | Yes |
| Geometry published is final | No | Yes, per attempt | Yes, after settle | Yes |
| New `sourceEventId` shape | No | Yes | No (v2 if late) | No |
| Schema or migration | None | None | None | None |
| Runner change | None | None | None | Yes |
| Reply mapping correct per order | Partly | Yes | Needs work | No |
| Owner rule needed | Duplicate rule | "second entry" message rule | Attempt rule | Delay rule |

The only model that keeps every accepted order visible without a Runner change
is M2. The only model that matches the source's own one-message behaviour is M1
or M3. These two goals conflict, and the source does not rank them.

---

## 6. Unresolved owner decisions

None of these is applied.

| # | Decision | Why the audit cannot settle it |
| --- | --- | --- |
| D1 | Model choice: M1, M2, M3 or M4 | Trade-off between "one announcement" and "no order lost" is an owner policy |
| D2 | Duplicate rule for two candidates under M1 or M3: first wins, newest wins, or both merged | Both are real orders; ranking them is a trading policy |
| D3 | Whether a second accepted order for one `signal_id` may ever reach subscribers | Depends on whether subscribers follow one entry or both |
| D4 | Duplicate rule for two `ORDER_RESULT` records under one `signal_id` | Needs the same answer as D2, plus a rule for one accepted and one rejected order |
| D5 | `order_ticket` projection for `ORDER_RESULT`: read `tracked_order`, or leave null and rely on raw JSON | A schema-contract choice |
| D6 | Publication query strategy: raise the bound, or page by signal group | Both are valid; paging changes the failure mode from "all" to "per group" |
| D7 | Result-reply profile source for a multi-order signal: first candidate, matching candidate by ticket, or per attempt | Needs D1 and D3 first |
| D8 | Whether the four affected signals are replayed as history and published at all | A backfill of 4 signals has its own message-volume rule |
| D9 | Whether a geometry change for the same `signal_id` is acceptable in the payload at all | Determines whether the `payload_sha256` immutability check needs a second identity |

---

## 7. Synthetic fixtures required before development

All values synthetic. No real account value and no real ticket.

| Fixture | Purpose | Assertion |
| --- | --- | --- |
| one signal, one candidate, one accepted order | baseline | one publication, `order_ticket` populated |
| one signal, two candidates, same SL, final entry deeper (BUY) | case A shape | the chosen model's rule is applied deterministically; no `signal_payload_immutable_conflict` |
| one signal, two candidates, final entry higher (SELL) | case D shape | same, mirrored |
| one signal, one accepted and one rejected order result | case B shape | accepted order is published; rejection is recorded, not merged |
| one signal, two accepted orders, two tickets | cases A, C, D | both tickets survive in evidence; publication outcome matches the approved model |
| `ORDER_RESULT` with `tracked_order` only | defect 1 | `order_ticket` column is either populated or documented as null by design |
| `result.order` differs from `tracked_order` | existing guard | `BROKER_ORDER_TICKET_CONFLICT` |
| 5,001 evidence rows with one signal split across a page boundary | pagination | no signal is published and quarantined in the same run |
| 201 distinct signals for the sweep | F11 | behaviour is explicit, not a silent empty result |
| same `signal_id`, both orders produce different pips at the same RR | F10 | the resolver reports a reasoned status, not a silent merge |
| replay of the same batch twice | idempotency | one publication set, same delivery states |
| `CANDIDATE` then crash before `ORDER_RESULT` | open group | `AWAITING_ORDER_RESULT`, no publication |

Files to extend, not replace:
`tests/signals/v31-runner-signal-adapter.test.mjs`,
`tests/signals/result-reply-pipeline.test.mjs`,
`tests/reporting/runner-lifecycle-event-adapter.test.mjs`,
`tests/reporting/d1-atomic-runner-ingest-repository.test.mjs`,
`tests/reporting/v31_runner_worker_atomic_e2e.py`.

---

## 8. Effect on the previous go/no-go list

`RUNNER_INGESTION_CONTRACT_RESOLUTION_20261213.md` item 4 ("duplicate-geometry
rule approved and covered by a test") was too narrow. The rule needs three
parts, not one: the candidate rule, the order-result rule, and the publication
identity rule. Items 5 and 6 stand unchanged.

New finding for that document's section 3.6: the cause of the four duplicates
is **not** only `seen_trigger` returning one key. It is that plus the unclosed
trigger candle. A rule that treats the second candidate as a duplicate of the
first will publish the less accurate of two real geometries.

---

## 9. What this audit did not do

- No D1 read or write, no migration, no row written.
- No Worker route enabled, no deploy, no HTTP request.
- No reservation, no Telegram call, no `AUTO_DELIVER` change.
- No change to the Runner, MT5, the event file, `develop` or `main`.
- No source file changed. Probe scripts ran from a temporary folder outside the
  repository and were deleted.
- No commit and no push.

Final state: branch `research/p0-stabilization-20261212`, HEAD `109909b`,
working tree holds five untracked files (the three earlier documents, the two
preflight scripts) plus this document. The Runner event file is 4,008,905 bytes
with SHA-256
`a68c27e27c6308b972c10876ae328512986a2f15a3b40d9605a6a237b254e2df`, identical to
the value recorded at the start of this audit.
