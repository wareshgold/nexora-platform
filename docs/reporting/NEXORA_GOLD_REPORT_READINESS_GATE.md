# Gold report readiness gate

Implementation: `src/reporting/gold-report-readiness-gate.mjs`.

The evaluator is a fail-closed checklist over explicit attestations. Missing flags are false. It does not derive evidence, approve strategy semantics, calculate report values, or enable any production feature.

It reports separate gates for:
- core account performance (verified local Runner source identity/provenance, complete history, verified time basis, complete position reconciliation, verified account currency);
- pip metrics (core account performance plus approved pip unit and aggregation policy);
- hypothetical 0.01-lot USD equivalent (verified USD account currency plus verified calculation method);
- VIP lifecycle outcomes (local Runner source attestation, position reconciliation, and approved lifecycle semantics);
- Telegram publication (core numerical report readiness plus verified Outbox integration, channel permissions, and delivery evidence contract).

**Important separation:** source identity/provenance is mandatory for every core performance report. An unavailable pip unit, hypothetical USD calculation, or VIP lifecycle classification does not suppress an otherwise verified gross account-performance report. Those optional fields must be omitted or marked unavailable. Core report readiness requires verified source attestation, a complete history snapshot, verified timestamp basis, completed position reconciliation, and verified account currency.

A non-USD account never becomes eligible for a hypothetical USD label through FX conversion. Missing source, time, reconciliation, or owner-policy attestations remain blockers for their respective capability. The `blockers` list covers all capability families; `reportBlockers` identifies blockers for the core account-performance report.

This gate is not wired to Worker routing or publication and cannot activate any path.
