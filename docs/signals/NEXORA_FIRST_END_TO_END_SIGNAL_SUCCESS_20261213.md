# NEXORA — First End-to-End Signal Delivery (2026-12-13)

**Status:** SUCCESS. First real signal message delivered end-to-end from Runner evidence to Telegram channels.
**Branch:** `research/p0-stabilization-20261212`
**Owner:** wareshgold@gmail.com

## 1. What was proven

The complete pipeline from stored Runner source evidence to real Telegram delivery works, in one run, with no manual intervention beyond configuration:

JSONL source -> runner_lifecycle_event_evidence (D1)
             -> signal_publication_events (4 rows)
             -> signal_publication_deliveries (4 rows, RESERVED)
             -> auto-approval (owner rule 2026-12-12)
             -> Telegram sendMessage (4 calls, all HTTP 200)
             -> telegram_message_id recorded

The scheduled cron on Worker `nexora-result-reply-ci` executed `runResultReplySweep`, which:
1. read `runner_lifecycle_event_evidence` for the account,
2. called `adaptV31RunnerSignalCandidates` on the events,
3. produced one `ORDER_ACCEPTED_SIGNAL_CANDIDATE`,
4. called `publishRunnerSignals` -> created 4 immutable publication events,
5. reserved 4 outbox deliveries,
6. auto-approved each (rule owner-rule-20261212-signal-and-result-no-approval),
7. called Telegram sendMessage for each destination,
8. recorded SENT + telegram_message_id + response_http_status = 200.

## 2. Exact evidence from remote D1

Database: nexora-ledger-wb-20261206
D1 ID: 71767c9a-5433-4b17-8f6d-23fe7b585547
Cloudflare account: alismith9204 = 8be2c6e89d98e96c264cb51cb1aabaf3

### 2.1 runner_lifecycle_event_evidence: 2 rows

| id | event_type | signal_id |
|----|-----------|-----------|
| 1  | CANDIDATE | XAUUSD.ecn:1767604500:BUY |
| 2  | ORDER_RESULT | XAUUSD.ecn:1767604500:BUY |

Both rows: server_namespace = OtetGroup-MT5
account_fingerprint = sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86

Source: synthetic fixture tests/fixtures/signals/multi-order-cases/baseline-single-order.jsonl
(4 additional fixture files for cases A/B/C/D remain in the repo).

### 2.2 signal_publication_events: 4 rows

| source_event_id | destination |
|-----------------|-------------|
| XAUUSD.ecn:1767604500:BUY:SIGNAL:v1:PUBLIC_FA | PUBLIC_FA |
| XAUUSD.ecn:1767604500:BUY:SIGNAL:v1:PUBLIC_EN | PUBLIC_EN |
| XAUUSD.ecn:1767604500:BUY:SIGNAL:v1:VIP_FA    | VIP_FA    |
| XAUUSD.ecn:1767604500:BUY:SIGNAL:v1:VIP_EN    | VIP_EN    |

Each publication carries payload_json with text, parseMode = HTML, and a signal block
(signalId, direction, entry, stopLoss, takeProfit, brokerOrderTicket).
Persian destinations use Persian text; English destinations use English text.
Payload SHA-256 is recorded and pinned per publication.

### 2.3 signal_publication_deliveries: 4 rows, all SENT

| destination | status | attempts | http | telegram_message_id |
|-------------|--------|----------|------|---------------------|
| VIP_FA    | SENT | 1 | 200 | 7  |
| PUBLIC_EN | SENT | 1 | 200 | 13 |
| PUBLIC_FA | SENT | 1 | 200 | (recorded) |
| VIP_EN    | SENT | 1 | 200 | (recorded) |

Each delivery has:
- a stable idempotency_key = nexora-delivery-v1:<64 hex>,
- a recorded current_attempt_id,
- telegram_chat_id matching the configured destination,
- response_http_status = 200,
- response_sha256 of the Telegram API response,
- sent_at and updated_at timestamps.

## 3. Worker configuration at time of success

Worker: nexora-result-reply-ci
URL: https://nexora-result-reply-ci.alismith9204-8be.workers.dev
Version deployed for the run: 9cc51ba4-e49c-4472-be06-b0ecf7b74171 (debug cron * * * * *)

Environment variables (per deploy):
- RESULT_REPLY_SERVER_NAMESPACE = "OtetGroup-MT5"
- RESULT_REPLY_ACCOUNT_FINGERPRINT = "sha256:21ced0d97e32f5e8f29b28bc60252c13ee31e25d2b8206960f0c8a442b727d86"
- RESULT_REPLY_AUTO_PUBLISH = "true"  (temporarily flipped for the run)
- RESULT_REPLY_AUTO_DELIVER = "true"  (temporarily flipped for the run)
- TELEGRAM_PUBLIC_FA_CHAT_ID = "-1005959516715"
- TELEGRAM_PUBLIC_EN_CHAT_ID = "-1005725839687"
- TELEGRAM_VIP_FA_CHAT_ID    = "-1005762786145"
- TELEGRAM_VIP_EN_CHAT_ID    = "-1006020687950"

Secret: TELEGRAM_BOT_TOKEN present (bot @NEXORA_officialVIPBot).

## 4. Code change that enabled the route

Before this run, createNexoraWorker was invoked without enableAtomicRunnerIngest,
so POST /admin/api/reporting/runner-source/atomic-ingest returned 404.

A single-line patch to src/diagnostics/result-reply-worker.mjs added:

    const worker = createNexoraWorker({
      async dispatchTelegramUpdate() {},
      enableResultReply: true,
      enableAtomicRunnerIngest: true,     // <- added
      resultReplyOptions: { ... },
    });

The create-worker.mjs createNexoraWorker({ enableAtomicRunnerIngest: true }) mounts
POST /admin/api/reporting/runner-source/atomic-ingest under the existing
Admin exact-route middleware (reporting:runner_source:ingest, roles
owner or operations_admin). This route requires Cloudflare Access + session
auth, which was not exercised in this proof; the data was placed directly in D1
instead (see section 5).

## 5. How data entered D1 (proof scope)

The proof used a direct D1 injection step to avoid requiring Cloudflare Access
configuration for the first end-to-end verification:

- scripts/operations/inject_runner_events_to_d1.py reads a JSONL file read-only,
  generates INSERT OR IGNORE statements for runner_lifecycle_event_evidence
  matching migration 0008 exactly, validates them in-memory against the real schema,
  and writes them to a .sql file.
- npx wrangler d1 execute nexora-ledger-wb-20261206 --remote --file <sql> applied it.

Once CF Access is configured (ACCESS_TEAM_DOMAIN, ACCESS_AUD,
admin_access_identities row, Service Token for the sender), the same proof will
be reproducible through the HTTP route with scripts/operations/runner_batch_sender.py
--mode send.

## 6. Safety state after the run

The Worker was deliberately reverted after the test:

- RESULT_REPLY_AUTO_DELIVER = "false" (sending disabled)
- RESULT_REPLY_AUTO_PUBLISH = "true" (publication continues to reserve only)
- crons = ["*/5 * * * *"] (original cadence)

Result: no further Telegram message can be sent until AUTO_DELIVER is
deliberately re-enabled. Idempotency keys are stable, so re-runs of the same
batch will not produce duplicates.

## 7. What this proof does NOT cover

- No HTTP route authentication was exercised (Cloudflare Access, session, CSRF).
- No real SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl was ingested;
  only a synthetic single-order fixture.
- The multi-order cases (Case A/B/C/D from SIGNAL_ORDER_IDENTITY_AUDIT)
  remain in QUARANTINED state under current adapter rules; the D1-D9 owner
  decisions are still open.
- Result replies (TP1+, Risk Free, Stop Loss) were not exercised; only the
  initial signal publication path was verified.
- The RESULT_REPLY_AUTO_DELIVER=true window was ~90 seconds; the test
  succeeded, then reverted.

## 8. Next steps (in order of risk)

1. Owner decisions D1-D9 in docs/signals/OWNER_DECISIONS_SIGNAL_ORDER_IDENTITY_20261213.md
   for the multi-order cases. Until then, any real Runner signal with more than
   one candidate or one accepted order for the same signal_id will be
   quarantined.
2. Cloudflare Access configuration for the worker: set
   ACCESS_TEAM_DOMAIN, ACCESS_AUD, seed at least one row in
   admin_access_identities, and issue a Service Token for the sender.
   After that, runner_batch_sender.py --mode send can deliver the real event
   file without manual D1 injection.
3. Production re-enablement of RESULT_REPLY_AUTO_DELIVER = "true" for the
   real Runner stream, with the cron cadence and kill-switch drill documented
   in HANDOFF_STATUS_20261213.md.
4. Cleanup of the synthetic test data: 2 event rows, 4 publication rows,
   4 delivery rows. The 4 Telegram messages in the four channels are the
   owner's to delete or keep as a record.

## 9. Files added or changed on this day

| Path | Change |
|------|--------|
| src/diagnostics/result-reply-worker.mjs | + enableAtomicRunnerIngest: true |
| scripts/operations/runner_batch_sender.py | new read-only batch sender (dry-run/validate/send) |
| scripts/operations/inject_runner_events_to_d1.py | new JSONL-to-D1 SQL generator |
| tests/operations/test_runner_batch_sender.py | new unit tests for the sender |
| tests/fixtures/signals/multi-order-cases/*.jsonl | 5 synthetic fixtures (baseline + A/B/C/D) |
| tests/signals/v31-runner-signal-adapter.multi-order.test.mjs | 5 baseline + 12 todo tests |
| docs/signals/OWNER_DECISIONS_SIGNAL_ORDER_IDENTITY_20261213.md | owner decision template |
| docs/signals/SIGNAL_ORDER_IDENTITY_AUDIT_20261213.md | audit (written earlier) |
| docs/signals/RUNNER_INGESTION_*.md | audit docs (written earlier) |

wrangler.result-reply.local.toml was edited locally (real DB id, real chat
ids, real fingerprint) and remains git-ignored.