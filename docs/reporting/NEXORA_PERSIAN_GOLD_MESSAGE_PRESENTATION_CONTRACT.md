# NEXORA Persian Gold Message Presentation Contract

**Status:** Owner-reviewed first implementation of Persian presentation templates; calculations and lifecycle classification remain upstream gates.
**Branch:** `feature/daily-weekly-gold-performance-20261207`
**Scope:** XAUUSD-only Persian Telegram message rendering. English localization is a later parity task.
**Transport:** Renderer returns Telegram HTML text and `parseMode: "HTML"`; it does not send messages.

## Owner-confirmed presentation decisions

- Visual direction: premium-trader — restrained, premium structure with prominent trade values.
- Put 🪙 immediately before `XAUUSD · طلا`.
- SELL uses 🔻 (red downward marker), not a red circle. BUY uses 🔺.
- Show RR1, RR2, RR3, RR4 as **price levels**, not ratio strings. The source stores Entry, SL, Risk and one TP at 4R; the separate source-aligned view-model builder projects RR1–RR3 from Entry/Risk using the owner's clarified R-level convention and preserves the source TP as RR4. These intermediate display levels are not broker partial TP orders or fill evidence.
- Remove account type/environment labels from customer-facing message templates.
- Include: **«رعایت مدیریت سرمایه الزامی است.»**
- Lifecycle copy is Persian. Do not show technical badges such as `TP1 REACHED` or `TRAILING EXIT`.
- Risk Free update contains both the Risk Free state and the final result. This is a current presentation choice and may be revised later.
- Public daily summary is hybrid: headline count/result metrics and hypothetical 0.01-lot equivalent when verified; no individual trade rows.
- VIP daily/weekly reports may include the supplied per-position/day breakdown.
- Daily/weekly closing copy may include a short Persian line with professional and light local tone. The renderer accepts a supplied reviewed phrase; it does not generate jokes.

## Message types implemented

1. Initial VIP signal.
2. TP1 reached update.
3. Risk Free + final exit update.
4. Stop-loss update.
5. Public daily summary.
6. VIP daily report.
7. Public weekly summary.
8. VIP weekly report.

## Data and safety boundary

The renderer is presentation-only:
- The message renderer itself does not derive RR levels. The separate `gold-rr-price-projection.mjs` validates source Risk against Entry/SL and source TP against 4R before producing the view model.
- Does not infer BUY/SELL or lifecycle state.
- Does not calculate pips, win rate, gross profit, or hypothetical USD.
- Does not perform FX conversion or volume scaling.
- Does not connect to MT5, D1, Worker, Telegram, or the network.
- Does not publish or enqueue messages.
- Escapes dynamic values for Telegram HTML and rejects messages exceeding 4096 characters.

All numeric strings are rendered exactly as supplied. Required RR price strings must be present; absent levels fail closed. `gold-signal-view-model.mjs` maps only XAUUSD-family source candidates and rejects inconsistent Entry/SL/Risk/TP data. Optional pips, gross P/L, currency, and hypothetical USD values are omitted when unavailable.

## Required upstream contracts still unresolved

- Attestation that the exact audited source/config blobs match the active local runtime; the audit is currently a repository snapshot, not a live-runtime attestation.
- Whether RR1 reached means a price touch or broker-confirmed fill; the source has one 4R TP and no separate RR1–RR3 broker TP fields.
- XAUUSD pip unit, rounding, and aggregation convention.
- Position reconstruction, partial-close policy, and final-close proof.
- Risk Free event evidence and the final-exit lifecycle mapping.
- Whether TP1 is a price touch or broker-confirmed fill, and how that source event maps to the signal.
- Gross P/L currency and whether swap/fee are separately displayed.
- Validated 0.01-lot hypothetical USD calculation.
- Win/loss and breakeven definitions.
- Time basis of MT5 history deals and Tehran interval normalization.
- Reviewed deterministic phrase bank.
- Persian/English parity from one immutable report snapshot.

This implementation does not make any of these unresolved items canonical. It is not a release authorization for customer publication.
