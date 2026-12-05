# SP2L V3.1 Source Event Audit for NEXORA

**Status:** Read-only source audit; research/transport mapping only. Not a canonical Strategy A definition and not authorization to publish.
**Audit date:** 2026-12-05
**Inspected source references:**
- `scripts/run_sp2l_author_replica_multi_symbol_forward_test.py` at `backup/v31-runtime-support-exact-20261201` (blob `08438ea866be6d8a42caf6dbfef4e4efafb261be`)
- `scripts/sp2l_v3_1_rr4_act40_config.py` at `fix/v31-deal-outbox-audit-recovery-20261205` (blob `f547df5e83c36a17373e331d1cd55002806a3ce6`)
- `scripts/run_sp2l_v3_1_xauusd_forward_test.py` at `fix/v31-deal-outbox-audit-recovery-20261205` (blob `5fe748639aa1ec45acb253dde887c677062a0217`)

## 1. Observed source flow

The inspected runner source shows this sequence:

1. The V3.1 config's `find_latest_candidate` returns a candidate containing `direction`, `trigger_time`, `theoretical_entry`, `sl`, `risk`, `tp`, `secondary_entry_2x`, and `symbol`.
2. The runner constructs a signal key as `symbol:trigger_time:direction`, assigns it to `candidate.signal_id`, and attaches configured volume.
3. The runner records a `SESSION_GATE` event and applies the configured volume guard.
4. It records `CANDIDATE`, then `ORDER_ATTEMPT`, then calls `execute_candidate`.
5. `execute_candidate` constructs a gateway `Signal` from the candidate's direction, symbol, theoretical entry, SL, TP, volume, signal ID, source label `AUTHOR_REPLICA_MULTI_FORWARD_TEST`, and gateway status `APPROVED`; it then calls `gateway.execute_signal`.
6. Only when `ORDER_RESULT.success` is true does the runner call `send_signal` and record `TELEGRAM_SIGNAL`.
7. The V3.1 wrapper overrides the generic runner's signal sender to use its XAU pip-size display convention. It does not replace the candidate-generation or order-result sequence.
8. Separately, the V3.1 lifecycle path queries MT5 broker history and emits `TELEGRAM_DEAL_LIFECYCLE` records for observed deals.

These are observed implementation facts about this research/demo runner. They do not establish canonical strategy rules or a live-publication policy.

## 2. Important distinction between event classes

| Source event / object | What the inspected code establishes | NEXORA treatment |
|---|---|---|
| `CANDIDATE` | A source-generated candidate and its candidate fields were recorded | Research candidate only; not publishable by default |
| `ORDER_ATTEMPT` | The runner attempted to submit the candidate through the configured gateway | Internal execution audit; never a customer signal |
| `ORDER_RESULT` | Gateway execution returned a result; success gates the subsequent signal notification | Not proof of a broker fill |
| `TELEGRAM_SIGNAL` | The runner attempted to send its own formatted signal notification; `success` is Telegram delivery status | Not trade-fill status and not independent signal approval |
| `PENDING_ORDER_LIFECYCLE` | MT5 order-state observation, including source order state fields | Lifecycle observation; map only after explicit status policy |
| `TELEGRAM_DEAL_LIFECYCLE` | MT5 broker-deal observation with deal/order/position identifiers and result fields | Deal notification, not a new signal |
| `POSITION_LIFECYCLE` | MT5 position snapshot fields were observed | Operational observation, not a new signal |

The durable V3.1 deal-notification outbox protects `TELEGRAM_DEAL_LIFECYCLE` notification delivery. It is not the producer of a new signal and must not be used as the initial VIP signal trigger.

## 3. Source/configuration facts observed

The inspected V3.1 config declares:

- Version: `SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101`
- Symbol base: `XAUUSD`
- Timeframe: `M1`
- `TP_R = 4.0`
- `ORDER_MODE = PENDING_LIMIT_RESEARCH`
- `SL_ANCHOR = SPIKE_CANDLE_EXTREME_RESEARCH`
- `PENDING_TTL_MINUTES = 30.0`
- `VOLUME = 0.01`
- Session policy label: `ALL_MARKET_HOURS`

These are the inspected research configuration values, not canonical production settings.

## 4. Blocking display inconsistency

The generic runner's `send_signal` formatter labels the target line `TP (1R)`. The inspected V3.1 config declares `TP_R = 4.0`.

Therefore, the existing rendered Telegram message must **not** be forwarded or reused as a NEXORA customer template. The structured candidate TP value and the formatter's static label are inconsistent. Any publisher must render from separately approved structured source fields and must not copy the existing message text.

The existing formatter also includes a research-only secondary-entry line and a pending-order label. Neither should be carried into NEXORA without an explicit field-level policy.

## 5. Mapping status

| Field / concept | Evidence found | Status for NEXORA |
|---|---|---|
| Source identity | Runner module and V3.1 version are present in code | Observed; source registry approval still required |
| Candidate identity | Deterministic `symbol:trigger_time:direction` key is assigned in runner | Observed for this runner; confirm uniqueness/retention policy before production use |
| Direction | Candidate field generated by source config | Research semantics only; no canonical approval |
| Entry / SL / TP / risk | Candidate fields generated by source config | Research values only; no customer publication approval |
| Secondary entry | `secondary_entry_2x` field exists in V3.1 candidate | Research-only; unresolved for publication |
| Order accepted/placed | Gateway result gates `send_signal`; configured order mode is research pending limit | Do not call a fill |
| Fill | Separate MT5 deal event with broker deal entry data | Broker-observed lifecycle; partial/multiple-deal aggregation policy unresolved |
| Pending state / expiry | Separate pending-order lifecycle and TTL path | Status vocabulary and customer-facing semantics need owner approval |
| Close / outcome | Separate broker deal lifecycle data | Reconciliation and outcome aggregation policy unresolved |
| Environment | V3.1 startup guard is Demo-only; events are marked non-canonical | Demo-only; never represent as live |
| Persian/English rendering | NEXORA localization contract exists | Must preserve exact machine values; rendering still needs fixtures |

## 6. Required safety decision before any route is enabled

The inspected V3.1 source is a Demo/research forward runner. It is not an approved live signal source. NEXORA must not silently route its events as live VIP signals.

Before a publisher route is enabled, the owner must explicitly choose one of these operating scopes:

1. **Demo/research notices only:** publish only clearly labeled non-live research/demo notices, with no implication of live customer performance; or
2. **Wait for an approved live source:** keep all trading-event routes disabled until a separately approved source and its field semantics are established.

Regardless of scope:
- AI does not generate or approve BUY/SELL decisions.
- No source values may be inferred, rounded, converted, or changed by localization.
- The publisher must be a deterministic delivery adapter, not a strategy engine.
- The existing Runner, MT5 state, and current Telegram Worker are not changed by this audit.
- No real signal has been published by this audit.

## 7. Next engineering gate

After the owner selects the source scope and approves the field mapping, create synthetic fixtures from the observed event sequence and test:
- candidate without successful order result;
- successful order result followed by signal-notification failure;
- duplicate source signal key;
- pending order versus broker-confirmed fill;
- multiple deal records linked to one order/position;
- cancellation/expiry;
- Demo/research environment rejection from any live route;
- Persian/English value parity;
- formatter mismatch rejection, including the `TP (1R)` label inconsistency;
- duplicate and partial delivery across the two VIP destinations.

No production route should be enabled before these fixtures and deterministic tests pass.
