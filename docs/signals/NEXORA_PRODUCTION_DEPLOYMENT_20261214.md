# NEXORA — Production Deployment (2026-12-14)

**Status:** PRODUCTION READY. End-to-end flow active.
**Branch:** research/p0-stabilization-20261212

## Architecture

Runner JSONL file
  -> Watcher (30s poll, read-only)
  -> D1 (runner_lifecycle_event_evidence)
  -> Cloudflare cron (every 5 min)
  -> signal_publication_events + deliveries
  -> Telegram (4 channels)
  -> Result replies (on TP/trail events)

Total delay: ~5.5 minutes (30s watcher + 5min cron).

## Components deployed

| Component | Status | Config |
|-----------|--------|--------|
| Worker `nexora-result-reply-ci` | Deployed | URL: nexora-result-reply-ci.alismith9204-8be.workers.dev |
| D1 database `nexora-ledger-wb-20261206` | Active | 34 tables, triggers recreated |
| Watcher process | Running | PID 6056, poll 30s, checkpoint-based |
| cron schedule | Active | `*/5 * * * *` |
| AUTO_PUBLISH | `true` | Signals published automatically |
| AUTO_DELIVER | `true` | Messages sent automatically |
| Account fingerprint | Set | `sha256:21ced0d9...b727d86` |
| Server namespace | `OtetGroup-MT5` | |

## Owner decisions D1-D9

All resolved. Model **M1** (first accepted order wins for multi-order signals).
Documented in `docs/signals/OWNER_DECISIONS_SIGNAL_ORDER_IDENTITY_20261213.md`.
Implemented in `src/signals/v31-runner-signal-adapter.mjs`.
669 tests pass, 0 fail.

## Fixes applied to Worker

### Fix 1: `enableAtomicRunnerIngest` + `enablePublicationApproval`
The result-reply-worker now mounts the atomic ingest route and backfills
pending RESERVED deliveries when the normal publication.sweep returns empty.

### Fix 2: `sweepResultReplies` in try/catch
Reply sweep errors no longer block primary signal publication. Logged as
`REPLY_SWEEP_ERR <message>` and continues with publications only.

### Fix 3: `RISK_FREE` event kind in resolver
`signal-best-outcome-resolver.mjs` now includes `"RISK_FREE"` in
`RISK_FREE_EVENT_KINDS` so the resolver maps `TRAIL_UPDATE`-derived
risk-free outcomes correctly.

### Fix 4: VIP ineligible for rejected outcomes
`signal-publication-filter.mjs`: VIP no longer returns `eligible=true`
for unclassified/rejected outcomes. VIP eligibility requires a verified
outcome (matches Public behavior on rejects).

## Live watcher

Script: `scripts/operations/runner_live_watcher.ps1`
Source: `F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103\artifacts\forward-test\SP2L_V3_1_XAUUSD_RR4_ACT40_FORWARD_EVENTS.jsonl`
Behavior:
- Polls file size every 30s
- On growth: reads only new bytes, parses events, resolves signal_id via linkage
  maps (order->signal, order->position, position->signal)
- Applies fallback: filled pending-limit orders share ticket as position
- Writes INSERT OR IGNORE to runner_lifecycle_event_evidence
- Updates checkpoint file with last processed byte offset

Linkage success rate on live file: 98.2% (439/447 TRAIL_UPDATE resolved).

## Control scripts

| Script | Purpose |
|--------|---------|
| `START-WATCHER.ps1` | Start watcher in hidden background window (uses -File, not -Command; verifies via CIM) |
| `STOP-WATCHER.ps1` | Stop all running watcher processes |
| `WATCHER-STATUS.ps1` | Show: process state, checkpoint, last 10 log lines |

## Sync tools (batch mode, legacy)

| Script | Purpose |
|--------|---------|
| `scripts/operations/sync_runner_events.ps1` | Sync simple CANDIDATE+ORDER_RESULT only, MaxRecords limited |
| `scripts/operations/sync_runner_lifecycle.ps1` | Full lifecycle with linkage (uses order->position fallback) |

The live watcher supersedes both for ongoing operation. Batch tools remain
for initial backfill or manual re-sync.

## Verified evidence (2026-12-14)

- 40 publications delivered (10 signals x 4 channels) - SENT
- 12 result replies delivered (3 TP1 signals x 4 channels) - SENT
- No REPLY_SWEEP_ERR after Fix 3
- Watch live: worker /health returns 200 `{"status":"ok"}`

## Live flow for next new signal

1. Runner appends CANDIDATE + ORDER_RESULT + (later) TRAIL_UPDATE + TELEGRAM_DEAL_LIFECYCLE
2. Watcher picks up new bytes within 30 seconds
3. cron publishes to all 4 channels within 5 minutes
4. On TP/trail events, cron reserves + sends reply on the original message

## Files added/modified on 2026-12-14

| Path | Change |
|------|--------|
| src/diagnostics/result-reply-worker.mjs | `enableAtomicRunnerIngest: true`, backfill, sweep try/catch, SCHEDULED_OK logging |
| src/signals/signal-best-outcome-resolver.mjs | Add `"RISK_FREE"` to RISK_FREE_EVENT_KINDS |
| src/signals/signal-publication-filter.mjs | VIP `eligible: false` for rejected outcomes |
| scripts/operations/runner_live_watcher.ps1 | New: read-only polling watcher with linkage + checkpoint |
| scripts/operations/sync_runner_events.ps1 | New: batch sync (simple events only) |
| scripts/operations/sync_runner_lifecycle.ps1 | New: batch sync with full linkage |
| START-WATCHER.ps1 | New: start watcher (background, WMI verify) |
| STOP-WATCHER.ps1 | New: stop all watchers |
| WATCHER-STATUS.ps1 | New: diagnostic status script |