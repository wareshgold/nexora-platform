# V3.1 Lifecycle Event Identity — Source Audit

**Status:** Read-only source audit. No canonical event-ID formula or customer-facing lifecycle policy approved.  
**Scope:** Existing V3.1 wrapper, imported runner, deal dedupe, tracked-deal history, startup recovery, and durable deal-notification outbox.  
**Source version:** `SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101`  
**Inspected repository:** `wareshgold/xauusd-strategy-a`, branch `fix/v31-deal-outbox-audit-recovery-20261205`.

## 1. Executive finding

The source has three different local deduplication mechanisms, none of which should be promoted wholesale into a NEXORA immutable event-ID contract:

1. **Deal observations:** deduplicated by the integer broker deal ticket. This is the strongest source identity currently observed, but the current local key is not namespaced by broker server/account/source instance. Do not assume the bare ticket is globally unique across independent accounts or source installations.
2. **Order snapshots:** deduplicated by `order_ticket:state_name`. This is a state-transition suppression marker, not a unique immutable observation ID. It omits timestamps and the rest of the payload.
3. **Position snapshots:** deduplicated by `POSITION:position_ticket:sl:tp`. This is a narrow SL/TP-change marker, not a complete position snapshot identity. It omits volume, prices, floating profit, and observation time.

Therefore, the adapter must preserve the raw source record and provide a separately validated observation identity. Until the source owner approves the namespace and event semantics, identity derivation remains **UNRESOLVED**. Do not invent a hash or composite formula.

## 2. Source-confirmed identity behavior

### 2.1 Deal records

- The V3.1 wrapper reads `deal.ticket` as the local deal key.
- `claim_deal_lifecycle_event(state, ticket)` stores that integer in `state.deal_events`.
- The durable deal notification outbox uses the string form of the same ticket as its pending-map key.
- The append-only event lookup checks `TELEGRAM_DEAL_LIFECYCLE.deal` for the same integer ticket.
- The source event carries deal, order, and position IDs, but does not emit a dedicated immutable `source_observation_id`.
- The event/outbox timestamp uses `deal.time` in seconds. The inspected path does not carry `deal.time_msc` into its lifecycle event envelope.

**Conclusion:** deal ticket is a source-provided stable record identifier within the broker's identity domain. The full NEXORA namespace (broker/server/account/source installation) and any versioning rule still require owner approval. Do not silently treat the bare ticket as globally unique.

### 2.2 Order records

The V3.1 wrapper creates the marker:

`<order ticket>:<mapped state name>`

The mapped state name is derived from the MT5 order-state code. The marker:
- suppresses repeated snapshots with the same ticket and state;
- allows a different state for the same ticket to be recorded;
- does not capture an event sequence number or source timestamp;
- can suppress a later observation that returns to a previously seen state;
- can suppress changed order fields when the state name is unchanged.

**Conclusion:** retain order ticket and raw state/code as source fields. The marker is not an immutable event ID and must not be used as one.

### 2.3 Position records

The V3.1 wrapper creates the marker:

`POSITION:<position ticket>:<SL>:<TP>`

The logged payload additionally contains type, volume, open/current prices, floating profit, and magic. Those fields are not part of the marker.

Consequences:
- volume, price, or floating-profit changes with unchanged SL/TP are suppressed;
- an SL or TP change creates a different marker;
- returning to an earlier SL/TP pair is suppressed if that marker was already seen;
- no broker observation timestamp or sequence is emitted in this event.

**Conclusion:** position ticket identifies the broker position, not each snapshot. Snapshot-event identity remains unresolved. Do not create a new event identity from SL/TP or the full payload hash without source-owner approval.

## 3. Order → position → deal linkage

The inspected V3.1 path:
1. recovers active owned orders/positions using exact symbol + magic;
2. resolves each tracked order using `history_orders_get(ticket=order_id)`;
3. obtains a position ID from the historical order when available;
4. queries `history_deals_get(position=position_id)`;
5. filters returned deals to the tracked symbol and linked order/position IDs;
6. sorts resulting deals by `(deal.time, deal.ticket)`.

Important distinctions:
- `history_deals_get(ticket=...)` is not used as an order lookup; the helper explicitly treats its ticket argument as a **deal** ticket.
- Empty history is a valid empty result. An exception or `None` is a query failure and must defer reconciliation, not be interpreted as no deals.
- A deal's `position_id` can link multiple order IDs to the same position.
- The wrapper walks the linked-order set and takes the first available signal metadata record. The set has no source-approved priority rule. If more than one linked order has signal metadata, the association is ambiguous and must be quarantined.
- The entry-price helper calculates a volume-weighted mean over matching runner-magic entry deals for the position. It does not by itself define customer-facing partial-fill or remaining-quantity semantics.

**NEXORA rule:** the adapter may propose a link only when exactly one signal metadata record is supported by the complete broker linkage. Zero matches means DEFERRED; multiple matches means QUARANTINED. Never rely on first-item iteration order.

## 4. Restart and replay behavior

- Startup recovery adds currently active owned orders and positions to tracking state after validating complete broker inventory.
- Deal history collection is based on tracked order/position IDs, not an unrestricted historical replay.
- The durable deal outbox is keyed by deal ticket and persists the original message/lifecycle payload.
- A pending outbox item is retried after restart. A delivered marker is written only after Telegram success and local outbox deletion.
- The append-only event journal can repair a missing lifecycle event from the durable outbox.
- Delivery is at-least-once across the Telegram/network/crash boundary; Telegram does not provide an application idempotency key.
- The current source's state sets and event log are operational recovery mechanisms, not a complete globally namespaced event ledger.

**Conclusion:** restart recovery supports re-observation of broker-owned deals and durable delivery recovery, but it does not resolve the missing source namespace or create order/position snapshot identities.

## 5. Timestamp findings

| Record | Source fields used by inspected path | Limitation |
|---|---|---|
| Deal | `deal.time` (seconds) for sorting/outbox timestamp | `time_msc` is not carried into the lifecycle envelope; timezone/normalization contract is not established |
| Order | `time_setup`, `time_done` (seconds) | no per-observation sequence; broker clock basis must be preserved |
| Position | no observation timestamp in lifecycle event | snapshot chronology cannot be reconstructed from this event alone |
| Trailing update | completed M1 bar time | identifies the evaluated bar, not a general position-snapshot sequence |

Preserve original raw timestamps and their source basis. Do not silently convert broker time to UTC or derive a monotonic event order where the source does not supply one.

## 6. Synthetic validation scope

The accompanying fixture set covers:
- replay of the same deal ticket;
- same numeric deal ticket in a different account namespace;
- order state changes and state recurrence;
- same order state with changed payload;
- position changes not represented in the marker;
- position marker recurrence;
- multiple signal metadata records on one position;
- zero/one/multiple signal-link candidates;
- valid empty history versus failed history query;
- restart recovery of a pending deal outbox item;
- second-resolution timestamp collision/ordering ambiguity.

These are synthetic contract checks, not claims that the broker generated these exact histories.

## 7. Decisions still requiring owner/source approval

1. Exact broker identity namespace for deal/order/position tickets.
2. Whether broker deal ticket alone is accepted as immutable source event identity within that approved namespace.
3. Whether `time_msc` is available and trustworthy for this account/server, and its timezone basis.
4. Whether order-state snapshots need an event stream/sequence beyond the current state marker.
5. Whether position snapshots should be transported at all, and if so what source sequence identifies each observation.
6. Explicit deterministic policy for multiple linked orders and multiple signal metadata records.
7. Customer-facing partial-fill, full-fill, partial-close, reversal, and remaining-volume semantics.

No values or formulas are guessed here.

## 8. Scope and safety

This audit adds documentation and synthetic fixtures only. It does not change the SP2L Runner, MT5, active D1 database, Cloudflare Worker, Telegram destinations, production routing, canonical strategy rules, or live execution.
