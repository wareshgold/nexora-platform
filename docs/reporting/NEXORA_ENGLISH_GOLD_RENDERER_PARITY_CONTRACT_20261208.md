# NEXORA English Gold Message Renderer — parity contract

**Status:** Research/development presentation layer; not connected to production publication.
**Branch:** `feature/english-gold-renderer-parity-20261208`
**Scope:** English-language XAUUSD initial signal, lifecycle update, and public/VIP daily and weekly report templates.

## Purpose

Provide English channel output with the same information structure and source-value handling as the existing Persian renderer. The English renderer consumes the same presentation view-model field names; localization changes labels and prose only.

## Function parity

| Message | Persian function | English function |
|---|---|---|
| Initial signal | `renderPersianGoldInitialSignal` | `renderEnglishGoldInitialSignal` |
| Lifecycle update | `renderPersianGoldLifecycleUpdate` | `renderEnglishGoldLifecycleUpdate` |
| Daily public report | `renderPersianGoldDailyPublicReport` | `renderEnglishGoldDailyPublicReport` |
| Daily VIP report | `renderPersianGoldDailyVipReport` | `renderEnglishGoldDailyVipReport` |
| Weekly public report | `renderPersianGoldWeeklyPublicReport` | `renderEnglishGoldWeeklyPublicReport` |
| Weekly VIP report | `renderPersianGoldWeeklyVipReport` | `renderEnglishGoldWeeklyVipReport` |

## Invariants

- The renderer accepts already validated view models and preserves supplied numeric strings. It does not derive or round RR prices, calculate pips/P&L/win rates, classify lifecycle events, or infer missing values.
- Initial signal requires all four supplied RR price strings and the same signal identity/direction/entry/SL fields as the Persian renderer.
- Supported lifecycle event keys remain exactly `TP1_REACHED`, `RISK_FREE_FINAL_EXIT`, and `STOP_LOSS_HIT`. Event classification and result pips must come from an upstream approved source.
- Public reports never expose individual position rows. VIP reports may render only rows explicitly supplied to the renderer.
- Weekly VIP daily breakdown renders only supplied day/result pairs; it performs no aggregation.
- Unavailable optional metrics are omitted. Hypothetical 0.01-lot USD values remain explicitly labelled hypothetical and are not represented as actual customer returns.
- Dynamic values are HTML-escaped. Output is bounded to Telegram's 4096-character message limit.
- Both language renderers return `{ text, parseMode: "HTML" }`; neither sends messages, creates Outbox records, or chooses a destination.

## Explicitly out of scope

No MT5 collection, timestamp interpretation, position reconciliation, pip/P&L calculations, lifecycle classification, D1 access, Worker route registration, Outbox/Attempt Ledger integration, Telegram API call, channel routing, customer publication, or production activation.

## Validation

Run:

```bash
node --test tests/reporting/english-gold-message-renderer.test.mjs
node --test tests/reporting/persian-gold-message-renderer.test.mjs
```

The parity tests use synthetic presentation inputs only. They do not establish source-data readiness or publication authorization.
