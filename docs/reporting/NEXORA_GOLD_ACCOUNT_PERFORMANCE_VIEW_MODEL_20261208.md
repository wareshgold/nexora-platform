# NEXORA Gold Account Performance View Model

**Status:** Research/development; pure aggregation over already reconciled evidence.
**Scope:** Daily/weekly gross account-performance fields for XAUUSD only.

## Inputs and mandatory gates

The builder consumes:
- An account namespace, privacy-safe account fingerprint, and verified ISO currency.
- A reporting window produced under the `Asia/Tehran` local-midnight contract.
- Explicit true attestations for Runner source provenance, complete history snapshot, verified timestamp basis, and complete position reconciliation.
- Position records already returned as `CLOSED_RECONCILED` by the strict MT5 position reconciler.

Every position must have a unique positive position ID, XAUUSD-family symbol, matching account/financial currency, close timestamp inside the supplied half-open UTC window, and finite gross profit before commission.

## Output

The view model contains only:
- Period label and Tehran reporting-window description.
- Count of reconciled closed positions.
- Sum of source reconciler `grossProfitBeforeCommission` values, tagged with the explicit basis `MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES`.\n\nThe MT5 reconciler sums the `DEAL_PROFIT` field and separately preserves commission, swap, and fee totals. Therefore the report label and both language renderers explicitly disclose that this figure excludes commission, swap, and fees. It must not be presented as net account P/L.
- The verified account currency.

Decimal aggregation uses base-10 integer arithmetic over the source numbers' decimal representations to avoid binary floating-point display artifacts. It does not apply an inferred currency precision or round the result.

## Explicit exclusions

The builder does not calculate pips, win/loss counts, win rate, net profit, commission-inclusive P/L, hypothetical USD values, lifecycle outcomes, RR target touches/fills, or customer-specific returns. It does not query MT5, D1, Worker, Outbox, Telegram, or Runner. It does not establish any attestation itself.

A caller must not set the attestations true merely because the collector returned HTTP success or a syntactically valid export. The current interval collector labels query completeness and returned timestamp basis as unverified; such data must remain blocked until independently attested.

## Test

```bash
node --test tests/reporting/gold-account-performance-report-view-model.test.mjs
```
