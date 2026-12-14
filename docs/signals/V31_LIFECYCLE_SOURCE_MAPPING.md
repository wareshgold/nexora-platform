# V3.1 Broker Lifecycle — Source-Aligned Mapping Register

**Status:** Read-only source mapping. No customer-facing status normalization approved.
**Source refs:**
- V3.1 wrapper: `scripts/run_sp2l_v3_1_xauusd_forward_test.py`, branch `fix/v31-deal-outbox-audit-recovery-20261205`, blob `5fe748639aa1ec45acb253dde887c677062a0217`
- Imported runner: `scripts/run_sp2l_author_replica_multi_symbol_forward_test.py`, branch `backup/v31-runtime-support-exact-20261201`; inspected source functions include `order_state_name`, `monitor_pending_order_lifecycle`, `monitor_position_lifecycle`, `_remember_position_links`, `position_entry_price`, and `_cancel_pending_order`.

## 1. Source-observed event families

| Event | Producer observation | Raw fields available | What must not be inferred |
|---|---|---|---|
| `PENDING_ORDER_LIFECYCLE` | Broker order record observed for a tracked runner-owned order | order ticket, state name/code, order type, setup/done times, magic, position ID, initial/current volume, open/current price, SL, TP | A customer-facing "filled" status from a single state snapshot without deal evidence |
| `PENDING_ORDER_EXPIRED` | Runner attempted TTL cancellation and recorded the cancellation result | order ticket, age, original order price/SL/TP, cancel result, outcome | Expired/cancelled merely because TTL elapsed; source records cancellation outcome separately |
| `POSITION_LIFECYCLE` | Broker position snapshot changed in tracked state | position ticket, magic, type, volume, open/current price, SL, TP, floating profit | A new signal, a final close, or realized outcome |
| `TELEGRAM_DEAL_LIFECYCLE` | A broker deal was observed and passed the runner's deal notification path | deal/order/position IDs, source signal ID if correlated, entry/reason codes, entry price, theoretical levels when linked, exit/deal price, profit, commission, swap, net | A separate signal, a complete position close, or a full-fill aggregate merely because one deal exists |
| `TRAIL_UPDATE` | Trailing SL modification attempt was logged | position, old/new SL, TP, success, retcode, completed-bar time and broker constraints | A new signal or a change to the original signal's entry/SL/TP fields |

All inspected lifecycle events are logged with `canonical: false`. These event names and raw values are source observations, not canonical strategy definitions.

## 2. Order-state vocabulary confirmed in source

The imported runner maps MT5 order-state constants to these strings:

- `STARTED`
- `PLACED`
- `CANCELED`
- `PARTIAL`
- `FILLED`
- `REJECTED`
- `EXPIRED`
- `REQUEST_ADD`
- `REQUEST_MODIFY`
- `REQUEST_CANCEL`
- `UNKNOWN_<state_code>` for an unmapped code

The string is a direct name mapping of the broker order state constant. It is not a complete customer lifecycle policy. In particular, a `PARTIAL` order state does not establish that the remaining volume has filled, and a `FILLED` order-state snapshot must be reconciled with deal records before reporting executed volume/price.

## 3. Deal correlation observed

The V3.1 wrapper:
- tracks order IDs and position IDs;
- links a deal's `position_id` to its `order` ID;
- looks up source signal metadata in `state.signal_orders` using linked order IDs;
- emits the source `signal_id` on a deal lifecycle event when metadata is found;
- uses a volume-weighted entry price over matching runner-magic entry deals when preparing a non-entry deal notification;
- defers a non-entry deal notification when no matching entry price can be established;
- deduplicates deal observations by broker deal ticket;
- separates the broker deal observation from the Telegram notification outbox state.

The current source selection takes the first linked order metadata record found. Where a position has multiple linked orders and more than one has signal metadata, the source does not establish an explicit conflict-resolution policy in this path. NEXORA must quarantine ambiguous correlation rather than choose or infer.

## 4. Cancellation / expiry observations

The V3.1 wrapper's pending TTL path:
- scopes eligible orders by symbol, runner magic, and limit-order type;
- calculates age from broker order setup time using a strict broker-clock check;
- calls the runner cancellation helper only after the configured TTL has elapsed;
- records a `PENDING_ORDER_EXPIRED` event containing the actual cancellation result.

The imported cancellation helper distinguishes dry-run from actual request and records an outcome based on the returned result. The event name contains "EXPIRED", but the cancellation result is a separate field. Therefore, a customer status such as `CANCELLED` must only be considered after a source-confirmed successful cancellation result; elapsed TTL alone is not enough.

## 5. Unresolved semantic gates

| Question | Source evidence | NEXORA decision |
|---|---|---|
| What counts as an initial fill? | Broker deals have entry codes; order state can be PARTIAL/FILLED | Do not normalize until entry-code and partial-fill policy is owner-approved |
| How are multiple entry deals aggregated? | Entry price helper computes volume-weighted price for linked runner-magic entry deals | Need a deterministic quantity/price aggregation policy and fixtures |
| When is a position fully closed? | Deal records include entry/reason, position ID and net components | Need explicit treatment of partial exits, close-by, reversal/in-out and remaining volume |
| Which order links to a signal when multiple linked orders exist? | Source iterates linked orders and takes the first metadata record found | Ambiguous correlation must quarantine; no arbitrary first-match rule |
| Does order state FILLED suffice for VIP "FILLED"? | State name is mapped from MT5 order state; separate deal stream exists | Require broker deal evidence and approved fill definition |
| Does a TTL event mean cancelled? | Event stores the cancel result and outcome | Require confirmed successful cancellation; never infer from age |
| Is floating position profit a final result? | Position snapshot exposes `profit`; deal lifecycle exposes profit/commission/swap/net | No; only reconciled closing-deal accounting may be used for realized result |
| Are lifecycle timestamps normalized? | Order/deal fields are broker epoch; wrapper applies explicit clock guards for expiry | Preserve raw source timestamp and timezone basis; normalization contract still required |

## 6. Safe NEXORA transport rule

Until the unresolved gates above are approved:
1. Preserve each raw source observation as an immutable event with exact source event type, source IDs, raw payload, and source version.
2. Link it to an existing signal only when exactly one approved source signal identity is established.
3. Do not convert order/deal events into a new signal.
4. Do not synthesize aggregate fill, remaining quantity, final close, or customer-facing status.
5. Quarantine missing or ambiguous links.
6. Keep the existing source's `canonical: false` provenance.
7. Do not send customer notifications from these observations yet.

This register does not modify the Runner, MT5, Telegram Worker, D1 database, or production routing.


## 7. Event identity audit

A separate read-only identity audit now records the exact source dedupe markers and their limitations:
- Deal: integer broker deal ticket; source namespace still requires approval.
- Order: `order_ticket:state_name`; state suppression marker, not immutable observation identity.
- Position: `POSITION:position_ticket:sl:tp`; narrow SL/TP marker, not full snapshot identity.

See [V3.1 Lifecycle Event Identity Audit](V31_LIFECYCLE_EVENT_IDENTITY_AUDIT.md) and its synthetic test fixtures. No identity formula is promoted to canonical.
