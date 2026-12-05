# Synthetic Fixture Coverage — V3.1 VIP Publication

**Status:** Engineering test material only. No live routing or customer delivery is enabled.

## What was added

- `src/signals/v31-pending-order-publication-gate.mjs`: a pure, side-effect-free validator for the inspected V3.1 pending-limit gateway result.
- `tests/signals/v31-pending-order-publication-gate.test.mjs`: deterministic unit tests for the publication gate.
- `tests/fixtures/signals/v31-publication-synthetic-fixtures.json`: synthetic lifecycle and bilingual-parity cases.

The validator does not create a signal, generate or adjust trade levels, translate content, send Telegram messages, or access MT5. It returns eligibility and the initial lifecycle state only.

## Gate behavior

The gate fails closed unless:
- an explicit `sourcePolicyApproved: true` is supplied by the future caller;
- candidate entry, SL, and TP are valid positive finite numbers;
- gateway result is successful and explicitly non-dry-run;
- order mode is exactly `PENDING_LIMIT_RESEARCH`;
- a valid non-zero broker order ticket exists;
- broker verification is explicitly true and all three price checks are true;
- the verified expected levels exactly match the structured candidate;
- broker-observed levels are within the gateway's reported tolerance.

A passing result is `ENTRY_PENDING`, never `FILLED`.

The `sourcePolicyApproved` argument is intentionally an explicit release control. This code addition does not itself approve the current runner as a production source.

## Fixture coverage

| Fixture | Required behavior |
|---|---|
| Verified pending order | Eligible as ENTRY_PENDING |
| Dry-run success | Reject |
| Gateway rejection | Reject |
| Ambiguous order-send result | Quarantine; do not publish or blindly retry |
| Missing broker ticket | Reject |
| Duplicate successful result | One logical signal and one delivery per destination |
| Pending then filled | Update existing signal lifecycle |
| Partial / multiple deals | Quarantine until source aggregation semantics are confirmed |
| Cancelled / expired pending order | Update existing lifecycle only after event mapping is confirmed |
| Persian / English parity | Exact structured-value parity |

The latter lifecycle and idempotency cases are deliberately expressed as expected behaviors, not implemented assumptions. The source's exact event semantics and durable delivery/reconciliation contract must be confirmed before implementing them.

## Local verification

From the repository root, run:

```powershell
node --test tests/signals/*.test.mjs
```

This is a local verification instruction only. No local test run is claimed by this commit.

## Safety boundary

No Runner, MT5, Cloudflare Worker, Telegram channel, secret, production route, canonical strategy rule, or live configuration was changed. The test fixtures are synthetic and are not executable trade instructions.
