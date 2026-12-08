# Gold report readiness gate

Implementation: `src/reporting/gold-report-readiness-gate.mjs`.

The evaluator is a fail-closed checklist over explicit attestations. Missing flags are false. It does not derive evidence, approve strategy semantics, calculate report values, or enable any production feature.

It reports separate gates for:
- account performance inputs (complete history, verified time basis, complete position reconciliation, verified account currency);
- pip metrics (account performance plus approved pip unit and aggregation policy);
- hypothetical 0.01-lot USD equivalent (verified USD account currency plus verified calculation method);
- VIP lifecycle outcomes (local Runner source attestation, position reconciliation, and approved lifecycle semantics);
- Telegram publication (numerical report readiness plus verified Outbox integration, channel permissions, and delivery evidence contract).

A non-USD account never becomes eligible for a hypothetical USD label through FX conversion. Missing source, time, reconciliation, or owner-policy attestations remain blockers. This gate is not wired to Worker routing or publication and cannot activate any path.
