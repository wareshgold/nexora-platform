# V3.1 Deal Notification Delivery Boundary Audit

**Status:** Source-aligned research audit and synthetic classifier only.  
**Production impact:** None. No Runner, MT5, Telegram, Cloudflare Worker, D1 database, or production configuration was changed.

## Audited source

Repository: `wareshgold/xauusd-strategy-a`  
Branch: `fix/v31-deal-outbox-audit-recovery-20261205`  
V3.1 wrapper: `scripts/run_sp2l_v3_1_xauusd_forward_test.py`  
Wrapper blob observed: `5fe748639aa1ec45acb253dde887c677062a0217`  
Outbox helper: `scripts/sp2l_deal_notification_outbox.py`  
Outbox helper blob observed: `f321a3d065711867bc93139c8793dd4118efef2b`

The audit is limited to the inspected source snapshot. It does not assert that a local runtime is currently running this exact snapshot.

## Observed source sequence

For a newly observed eligible broker deal, the wrapper:

1. Collects broker history for tracked order/position IDs. Query failure defers processing; it is not treated as an empty result.
2. Skips a deal already present in the in-memory `state["deals"]` set.
3. Claims the deal ticket in `state["deal_events"]` through `claim_deal_lifecycle_event`.
4. Calls `enqueue_and_deliver_notification`, which persists the rendered message and lifecycle event in the JSON outbox before attempting Telegram.
5. Calls the Telegram sender.
6. Appends `TELEGRAM_DEAL_LIFECYCLE` to the event journal, including the returned success boolean.
7. On a success response, removes the outbox row with `mark_delivered`, adds the ticket to `state["deals"]`, and saves state.

At the start of each scoped lifecycle poll, `retry_pending_notifications` runs before querying new broker history. For each matching pending item it attempts Telegram again, repairs a missing lifecycle journal event, removes the outbox row after a success response, adds the ticket to state, emits a delivered marker, and saves state.

## Failure boundaries and what survives

| Failure boundary | Durable evidence that may remain | Consequence on restart / next poll |
|---|---|---|
| Before outbox enqueue completes | No guaranteed outbox item; in-memory claim may exist until process exits | Broker history can be observed again; the process-local claim is not a durable delivery ledger |
| After enqueue, before Telegram call | Pending outbox row | Safe-to-send cannot be proven from the outbox row alone because there is no persisted send-attempt state |
| During Telegram call / response lost | Pending outbox row; possibly no journal event | Acceptance is ambiguous; current retry loop sends again, so duplicate delivery is possible |
| Telegram accepted, journal append failed | Pending outbox row; Telegram may already contain message | Current retry loop may resend |
| Journal append succeeded, outbox deletion failed | Journal can record `telegram.success=true`; pending outbox row remains | Current retry loop does not consult the journal success field before sending; duplicate delivery is possible |
| Telegram returned failure | Pending outbox row; journal may record `telegram.success=false` | The wrapper result does not, by itself, prove whether Telegram accepted the message before an intermediary failure; automatic retry may duplicate |
| Outbox deletion succeeded, state save failed | Outbox row is absent; state may not contain the delivered deal | Journal and delivered marker are expected to aid recovery, but state/journal reconciliation is not an atomic transaction |

## Confirmed limitations

- The JSON outbox schema stores deal ticket, symbol, deal time, order, position, rendered message, and lifecycle event. It does not store a durable `SENDING` attempt marker, attempt number, lease, or an explicit ambiguous outcome.
- `_attempt_notification_send` converts any raised exception into `success=False`. It does not distinguish definite Telegram rejection from a timeout or lost response after possible acceptance.
- `retry_pending_notifications` sends every matching pending item before checking/repairing the event journal. The journal lookup only controls whether to append a lifecycle event; it is not used as a send deduplication gate.
- `enqueue_and_deliver_notification` also sends the original pending payload when a duplicate enqueue finds an existing item.
- `mark_delivered` removes the pending row only after a success response. If that local persistence fails after Telegram accepted the message, the row is restored in memory and can be retried.
- The source comments correctly describe the delivery model as at-least-once. Telegram `sendMessage` does not provide an application idempotency token, so exactly-once delivery across the network/crash boundary is not established.

## Research-only fail-closed evidence classifier

The companion pure helper classifies evidence; it does not send or retry messages:

- `SAFE_TO_SEND`: a durable outbox item exists and independent evidence proves no send attempt began.
- `SAFE_TO_RETRY`: a durable outbox item exists and independent evidence proves definite non-acceptance plus a retryable failure.
- `DO_NOT_RESEND_RECONCILE_LOCAL_STATE`: Telegram acceptance, a successful journal record, or a delivered marker is already evidenced.
- `UNKNOWN_NO_AUTOMATIC_RESEND`: the send may have occurred, or the available state cannot prove either non-attempt or definite rejection.

Important: the audited V3.1 outbox does not persist the evidence needed to distinguish a crash before the send call from a crash during/after the call. Therefore a pending row recovered after restart is not, by itself, proof that the message is safe to send again. The classifier is a research contract for future adapter evidence, not an integration into the V3.1 Runner.

## Relationship to the isolated NEXORA D1 outbox

The separate NEXORA D1 repository already models `SENDING`, `FAILED_RETRYABLE`, `UNKNOWN`, and `QUARANTINED`. Expired sending leases transition to `UNKNOWN`, not to an automatic retry state. Its current tests cover timeout ambiguity and lease expiry. This is a more conservative delivery-state model than the inspected V3.1 local JSON outbox.

That D1 implementation is isolated engineering code. Its migration has not been applied to the active Worker or production D1, and this audit does not authorize deployment or migration.

## Synthetic validation

Fixture set: `NEXORA_V31_DEAL_DELIVERY_BOUNDARY_SYNTHETIC_001`.

The tests exercise the evidence classifier against synthetic crash/failure scenarios. They do not connect to MT5, Telegram, Cloudflare, or any production service.

Run locally:

```powershell
node --test tests/signals/v31-deal-delivery-boundary-classifier.test.mjs
```

## Next source-resolution gates

1. Decide whether the V3.1 local outbox remains research-only or whether a separately reviewed replacement is desired. Do not patch the active Runner implicitly.
2. If a replacement is proposed, persist a send-attempt claim before the external call and distinguish definite non-acceptance from ambiguous transport outcomes.
3. Preserve `UNKNOWN` across restart and require explicit reconciliation before any resend.
4. Ensure journal repair and delivery-state repair are independent; a journal append must not accidentally trigger a resend.
5. Add fault-injection tests for process termination after every durable and external boundary.
6. Keep the NEXORA D1 migration isolated until a separate explicit deployment authorization.

No canonical strategy rules, signal source identity, fill semantics, or trading execution behavior are defined by this audit.


## Fault-injection crash matrix

Companion fixture: `tests/fixtures/signals/v31-deal-delivery-crash-matrix-fixtures.json`.  
Companion test: `tests/signals/v31-deal-delivery-crash-matrix.test.mjs`.

The matrix models restart-visible persisted evidence after six injected process-stop points:

1. Before outbox persistence.
2. After outbox persistence but before the Telegram call.
3. During the Telegram call before a response is persisted.
4. After simulated Telegram acceptance but before the journal append.
5. After a successful journal append but before outbox deletion.
6. After outbox deletion but before state save.

The crash-stage label is test metadata only; the classifier receives only the persisted evidence object. Knowing in a test that a crash was injected before the send call must not leak into a production decision unless an equivalent durable marker exists.

For the current V3.1 source, stages 2–4 collapse to the same restart-visible state: pending outbox row with no persisted attempt/result. They therefore classify as `UNKNOWN_NO_AUTOMATIC_RESEND`, even where the synthetic test knows the send had not yet begun or had already been accepted. That is deliberate and exposes information the current outbox does not persist.

After a successful journal append, journal evidence blocks resend even if outbox deletion or state save has not completed. Recovery at those stages is local reconciliation, not another Telegram send.

Run:

```powershell
node --test tests/signals/v31-deal-delivery-crash-matrix.test.mjs
```

These are deterministic fault-injection contract tests over synthetic persisted-state snapshots. They do not kill a process, invoke the Runner, call Telegram, or prove runtime filesystem atomicity.
