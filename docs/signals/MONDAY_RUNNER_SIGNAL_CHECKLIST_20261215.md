# Monday go-live checklist — Runner signals and result replies

Branch: `research/p0-stabilization-20261212` (commit `7066c89` or later).
Date: Monday 2026-12-15.
Scope: apply pending D1 migrations, deploy the result-reply Worker, set variables/secrets, and start the read-only Runner relay. Nothing here edits the Runner, MT5, or any source file.

Rules for this checklist:
- Do each step in order.
- Stop at any step that fails. Do not continue past a failed step.
- Keep the Runner and MT5 untouched. The relay reads the event file only.
- No command here runs without the owner's explicit go-ahead for that step.

## 0. Preflight (no writes)

1. Confirm the working tree is clean:
   `git status --short` (expect empty output).
2. Confirm the branch and commit:
   `git branch --show-current` (expect `research/p0-stabilization-20261212`).
   `git log --oneline -1` (expect `7066c89` or later).
3. Confirm the local test suite is green:
   `node --test tests/` (expect 664 pass, 0 fail).
4. Confirm the remote D1 migrations are already applied and no Worker deploy has been run yet:
   `npx wrangler d1 migrations list <D1_DATABASE_NAME> --remote` (expect no migrations to apply).
5. Confirm the Runner process is running and its event file is being written.
   Do not restart, pause, or modify the Runner.
6. Confirm the MT5 terminal is running and untouched.

## 1. Remote D1 migrations (owner approval required)

Database: `<D1_DATABASE_NAME>` (id `<D1_DATABASE_ID>`).
Database confirmed on 2026-12-13: `nexora-ledger-wb-20261206`
(id `71767c9a-5433-4b17-8f6d-23fe7b585547`, account `alismith9204`).
Status on 2026-12-13: **done**. Applied `0001`-`0012`.
The owner approved the remote apply on 2026-12-13, and step 1 is complete.

Applied on 2026-12-13 (remote, account `alismith9204`):
- `0007_mt5_history_deal_evidence.sql`
- `0008_runner_lifecycle_event_evidence.sql`
- `0009_gold_report_publication_atomicity.sql`
- `0009_runner_source_record_quarantine_receipts.sql`
- `0010_durable_publication_authorization.sql`
- `0011_publication_approval_evidence.sql`
- `0012_runner_ingest_projection_batch_staging.sql`

Backup taken before the apply:
`C:\\nexora-backups\\nexora-ledger-wb-20261206-pre-0007-0012-20261213.sql`.
Run with `--config wrangler.remote-ledger.local.toml` (local only, gitignored).

Result: `d1_migrations` holds 13 rows, and `migrations list --remote` reports no migrations to apply.
The table count went from 18 to 34. The new tables are:
`gold_report_publication_receipts`, `gold_report_revision_records`, `gold_report_supersession_events`,
`mt5_history_deal_conflicts`, `mt5_history_deal_evidence`, `runner_ingest_batch_conflicts`,
`runner_ingest_batch_receipts`, `runner_ingest_projection_batch_staging`, `runner_lifecycle_event_conflicts`,
`runner_lifecycle_event_evidence`, `runner_source_record_conflicts`, `runner_source_record_evidence`,
`runner_source_record_quarantine`, `signal_publication_authorization_audit`,
`signal_publication_authorization_reservations`, `signal_publication_authorizations`.

Do not apply `0001`-`0012` again; they are already applied.

1. Back up the current D1 database (export to a local file). Store it outside the repo.
2. Dry-run the migration list:
   `npx wrangler d1 migrations list <D1_DATABASE_NAME> --remote`
3. Apply:
   `npx wrangler d1 migrations apply <D1_DATABASE_NAME> --remote`
4. Verify each pending migration now shows as applied (done on 2026-12-13):
   `npx wrangler d1 migrations list <D1_DATABASE_NAME> --remote`
5. Verify the new tables exist:
   `npx wrangler d1 execute <D1_DATABASE_NAME> --remote --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name;"`
   Expect at least: `runner_lifecycle_event_evidence`, `signal_publication_events`,
   `signal_publication_deliveries`, `signal_publication_authorizations`.
6. If any step fails: stop. Restore from the backup. Do not retry blindly.

## 2. Worker deploy (result-reply Worker)

Config file: `wrangler.result-reply.toml` (tracked, placeholder id).
Worker name: `nexora-result-reply-ci` (rename in the toml if a production name is required).

Status on 2026-12-13: **deployed**.
The deploy used a local-only config, `wrangler.result-reply.local.toml` (in `.gitignore`),
with `database_id = "71767c9a-5433-4b17-8f6d-23fe7b585547"`.
Worker URL: `https://nexora-result-reply-ci.alismith9204-8be.workers.dev`.
Version ID: `b271fb2e-f8f4-4a60-b868-3f5e74c42db7`.
`GET /health` returned `{"service":"nexora-isolated-worker","status":"ok"}`.
The vars are still empty, so the cron run stops at `SWEEP_NOT_CONFIGURED` and sends nothing.

1. Set the real D1 database id in `wrangler.result-reply.toml`
   (`database_id = "<D1_DATABASE_ID>"`). Do this in a local copy only; do not commit secrets.
2. Deploy:
   `npx wrangler deploy --config wrangler.result-reply.toml`
3. Verify the health endpoint:
   `curl -s https://<worker-host>/health` (expect `{"service":"nexora-isolated-worker","status":"ok"}`).
4. Do not enable any other Worker option. Only `enableResultReply: true` is on.

## 3. Variables and secrets

Status on 2026-12-13: **partly done**.
- `TELEGRAM_BOT_TOKEN` is stored as a Worker secret (`@NEXORA_officialVIPBot`).
- All four chat ids are set in the local config and are live on the Worker.
  Each id was checked with `getChat` and returned `type=channel`.
- `RESULT_REPLY_SERVER_NAMESPACE` is `OtetGroup-MT5`.
- `RESULT_REPLY_ACCOUNT_FINGERPRINT` is still empty, so the cron run stops at
  `SWEEP_NOT_CONFIGURED` and sends nothing.
- `RESULT_REPLY_AUTO_DELIVER` is `false`.
- The bot webhook already points at `https://nexora-assistant.alismith9204-8be.workers.dev/telegram/webhook`.
  The bot is shared with that Worker; sending to a channel still works.

Set these on the deployed Worker (Cloudflare dashboard or `wrangler secret put` / `vars`).

Secrets:
- `TELEGRAM_BOT_TOKEN` — the bot token. Use `wrangler secret put TELEGRAM_BOT_TOKEN`.
- `TELEGRAM_WEBHOOK_SECRET` — webhook secret (if the Worker also receives updates).

Vars (in `wrangler.result-reply.toml` `[vars]` or dashboard):
- `TELEGRAM_PUBLIC_FA_CHAT_ID` — public FA channel id.
- `TELEGRAM_PUBLIC_EN_CHAT_ID` — public EN channel id.
- `TELEGRAM_VIP_FA_CHAT_ID` — VIP FA channel id.
- `TELEGRAM_VIP_EN_CHAT_ID` — VIP EN channel id.
- `RESULT_REPLY_SERVER_NAMESPACE` — the Runner account namespace (e.g. `OtetGroup-MT5`).
- `RESULT_REPLY_ACCOUNT_FINGERPRINT` — `sha256:` + 64 hex chars.
- `RESULT_REPLY_AUTO_PUBLISH` — `true` (default; set `false` to skip signal publication).
- `RESULT_REPLY_AUTO_DELIVER` — start with `false` for the first run; switch to `true` only after a successful reserve-only run.

Admin access (already configured for the main Worker; reuse the same values):
- Cloudflare Access / admin session settings per `create-worker.mjs`.

Verify with:
`npx wrangler tail --config wrangler.result-reply.toml` (watch for errors; Ctrl+C to stop).

## 4. First run: reserve only (no send)

1. Trigger the scheduled handler manually, or wait for the next cron tick (`*/5 * * * *`):
   `npx wrangler triggers tail` is not available; use the dashboard "Run" button or wait.
   Alternatively call the reserve route directly for one known signal:
   `curl -s -X POST https://<worker-host>/admin/api/signals/results/replies/reserve ...`
2. Check the Worker logs. Expect `status: "OK"` and reserved deliveries.
3. Confirm in D1 that new events exist:
   `SELECT COUNT(*) FROM signal_publication_events;`
   `SELECT COUNT(*) FROM signal_publication_deliveries WHERE status='RESERVED';`
4. Only if the reserve run is clean: set `RESULT_REPLY_AUTO_DELIVER = "true"` and redeploy vars.

## 5. Turn on the Runner relay (read-only)

The relay reads the Runner event file only. It never writes to it.

1. Pick a checkpoint directory outside the Runner directory and outside the repo:
   e.g. `C:\nexora-relay-state\`.
2. Confirm the Runner event file path and its framing (JSONL). Do not guess; inspect a read-only sample first.
3. Set environment variables for the uploader (see `scripts/reporting/upload_runner_lifecycle_event_export.py`):
   - `NEXORA_RUNNER_INGEST_URL` = `https://<worker-host>/admin/api/reporting/runner-events/ingest`
   - `NEXORA_RUNNER_INGEST_TOKEN` (Cloudflare Access / admin session token) — from a secret store, never on the command line.
   - Account namespace and fingerprint as used by the Worker.
4. Extract one bounded batch (read-only):
   `python scripts/reporting/extract_runner_lifecycle_events.py --source "<runner-event-file>" --output "<batch.json>" --max-events 100`
5. Upload the batch:
   `python scripts/reporting/upload_runner_lifecycle_event_export.py --input "<batch.json>"`
   Expect `ok: true`, `sourceStatus: "OK"`, `conflicts: 0`.
6. If the upload succeeds, enable the recurring relay process (operator-supervised first). Start it in a visible terminal, not as a background daemon, for the first day.
7. Watch the first three batches complete before leaving it unattended.

## 6. Verification after go-live

1. A new Runner signal appears in both VIP and public channels within 5 minutes of the Runner emitting it.
2. The initial signal message is the existing FA/EN renderer format with RR1-RR4.
3. When a target is reached, a result reply appears on the original message in each channel (including public), never as a standalone post.
4. `signal_publication_events` grows by 4 per accepted signal (one per channel).
5. No `editMessageText` call appears in logs.
6. Runner CPU and file handle count are unchanged (the relay is read-only).
7. D1 migration list shows all pending migrations applied.

## 7. Rollback

- Worker: `npx wrangler rollback --config wrangler.result-reply.toml` (or redeploy the previous version).
- Migrations: not reversible automatically. Restore from the pre-migration backup (step 1.1).
- Relay: stop the relay process. The checkpoint stays in place; the Runner is unaffected.
- To pause sending without undeploying: set `RESULT_REPLY_AUTO_DELIVER = "false"` and redeploy vars. Reserve continues; nothing is sent.

## 8. Do not do on Monday

- Do not modify the Runner or MT5.
- Do not run the relay with write access to the event file.
- Do not apply migrations to any other database.
- Do not deploy any Worker other than `wrangler.result-reply.toml`.
- Do not connect Telegram webhooks to the Runner.
- Do not enable `enableGoldReportingIngest` or `enableAtomicRunnerIngest` unless separately approved.