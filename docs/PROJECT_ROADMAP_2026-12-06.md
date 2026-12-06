# NEXORA — Current Project Roadmap

Snapshot date: 2026-12-06
Working repository: `wareshgold/nexora-platform`
Active integration branch: `develop`
Roadmap status: engineering and controlled infrastructure foundation; not production-release ready.

This snapshot supplements the original `docs/DEVELOPMENT_PLAN.md`. It records the current state across the Telegram product, delivery infrastructure, security, administration, subscriptions, and release operations. It does not authorize deployment, customer activation, payment collection, signal publication, or trading execution.

## 1. Product and safety baseline

### Confirmed foundation

- NEXORA public brand and positioning are established: **Precision. Intelligence. Infrastructure.**
- Persian and English public Telegram channels are configured.
- Persian and English VIP channels are private.
- Telegram assistant command foundation exists: `/start`, `/help`, `/services`, `/channels`, `/about`, `/contact`.
- The existing `nexora-assistant` Worker is the protected deployed endpoint; it must not be overwritten during isolated development.
- The owner reported that six introductory posts have been published across the public channels and the same logo is configured on the four channels.
- VIP membership activation, payment collection, customer onboarding, and real signal publishing remain gated.

### Non-negotiable boundaries

- No production Worker deployment or replacement without explicit owner approval.
- No production D1 migration or data mutation as part of routine engineering.
- No Telegram message publication or customer invitation without explicit authorization.
- No bot token, Cloudflare token, webhook secret, customer record, or account credential in Git.
- Keep Research, Demo, and Real explicitly separated.
- Automated trading and any MT5/strategy-engine integration remain separately authorized work, not part of this infrastructure phase.
- AI may assist research, engineering, validation, documentation, and analytics; it does not define canonical trading rules or issue production BUY/SELL decisions.

## 2. Completed foundations

### Repository and Telegram foundation

- Private repository created with `main` and `develop`.
- Security and secret-handling baseline committed.
- Telegram VIP channel foundation merged (PR #1).
- Isolated Telegram access diagnostics merged (PR #2).
- CI/security corrections merged (PR #3).
- Four-destination read-only diagnostics merged (PR #4): `PUBLIC_FA`, `VIP_FA`, `PUBLIC_EN`, `VIP_EN`.
- Read-only diagnostics are fail-closed and require separately configured exact numeric channel IDs.

### Security and delivery engineering

- Isolated P0 security work includes migrations 0001–0003 and read-only diagnostics.
- Attempt Ledger design, implementation, and evidence audit are under review in PRs #5, #6, and #8; they are not merged.
- Disposable Remote D1 staging database exists: `nexora-attempt-ledger-staging-20261205`, UUID `4610ae8b-7ff9-41b4-94f1-0df339cf6a4f`, region WEUR.
- Migrations 0001–0006 have been applied to that staging database only.
- Remote evidence-integrity probes passed: accepted evidence persisted; accepted-evidence rewrite and incomplete acceptance were rejected.
- Independent concurrent Remote D1 claim experiment passed for one synthetic delivery: one claim changed the row, the competing claim changed zero rows, and read-back showed exactly one IN_FLIGHT attempt and one CLAIMED audit row.
- PR #8 head before the new evidence-documentation commit had successful GitHub Actions runs #121, #122, and #123; the evidence-documentation update requires fresh CI on the new head.

## 3. Active pull requests — all Draft, none merged

| PR | Scope | Current status | Next gate |
|---|---|---|---|
| #5 | Attempt Ledger design closure | Open, Draft; docs-only | Reconcile design decisions with implementation and evidence; then review |
| #6 | Attempt Ledger implementation, migration 0005, local/remote validation | Open, Draft | Review implementation against #5 and #8; close remaining remote transition probes |
| #8 | Evidence immutability, migration 0006, retry/reconciliation audit | Open, Draft | Fresh CI after audit evidence update; additional remote transition probes; final review |

Do not merge these PRs merely because individual tests pass. Review dependency order, branch bases, migration compatibility, CI on final heads, and the complete diff first.

## 4. Priority workstreams

### P0 — Close Attempt Ledger safely

1. Preserve the remote claim-race evidence in the PR #8 audit report.
2. Run isolated staging probes for:
   - definite rate-limit rejection followed by a retry claim creating attempt #2;
   - lease expiry from SENDING to UNKNOWN;
   - proof UNKNOWN cannot be automatically reclaimed for another send;
   - exact same-attempt/same-invocation late-success reconciliation;
   - duplicate late-success reconciliation idempotency;
   - concurrent reconciliation or competing state transitions where a deterministic safe fixture can be constructed.
3. Verify attempt and audit counts, outcomes, and immutable history after each transition.
4. Review PR #5 design closure against PR #6 and PR #8 implementation.
5. Obtain fresh CI on the final PR #8 head and on any rebased/updated PR heads.
6. Only then prepare an explicit merge sequence. Keep all PRs Draft until reviewed.

### P1 — Finish isolated Worker and upstream template decisions

1. Record the exact upstream template repository URL, commit, and license.
2. Audit routes, Telegram handlers, authentication, authorization, schema, UI/build setup, dependencies, and install scripts.
3. Identify phone-number collection and remove it unless separately approved.
4. Identify and redesign unsafe privilege-escalation paths.
5. Verify webhook secret validation and request handling.
6. Produce a documented adopt/reject decision before importing template code.
7. Decide whether the existing public test Worker `nexora-p0-d1-check` is still needed; disable/delete only after confirming it is not required for ongoing diagnostics.
8. Keep all development Worker/D1 resources isolated from the deployed `nexora-assistant`.

### P1 — Administrator identity and access control

The hybrid admin-auth model has been selected conceptually; implementation and full validation remain open.

1. Finalize administrator identity and bootstrap procedure.
2. Implement least-privilege roles and permissions.
3. Define session creation, expiry, rotation, revocation, and CSRF/request-origin protections as applicable.
4. Add rate limits and fail-closed behavior to privileged routes.
5. Add append-only administrative audit events.
6. Test unauthorized, expired, replayed, and privilege-escalation paths.
7. Keep admin endpoints inaccessible until the full gate passes.

### P1 — User, VIP entitlement, and subscription model

1. Define minimal user identity fields and data-retention limits.
2. Define subscription states, plan identifiers, start/end times, grace/expiry, renewal, suspension, and cancellation.
3. Define the authoritative entitlement check for each VIP destination.
4. Design safe Telegram private-channel membership verification and invite lifecycle.
5. Define payment-provider integration only after provider, legal, and operational requirements are reviewed.
6. Add audit events for subscription and entitlement changes.
7. Test duplicate updates, retries, expired subscriptions, refunds/cancellations, and manual support overrides.
8. Do not invite customers or activate paid membership until these controls are complete.

### P1 — Telegram delivery and operational reliability

1. Keep the four-destination diagnostics read-only until send authorization is separately approved.
2. Complete Attempt Ledger validation and review the send-response evidence contract.
3. Define per-destination idempotency, lease ownership, retry classification, UNKNOWN handling, and reconciliation behavior.
4. Add operational health/heartbeat and structured, secret-safe logs.
5. Define alerting for webhook failures, stuck deliveries, expired leases, and D1 errors.
6. Document operator recovery procedures without allowing an ambiguous send to be resent automatically.

### P2 — Public channel and service readiness

1. Review Persian and English channel descriptions, pinned navigation, service descriptions, support/contact route, and posting cadence for consistency.
2. Keep public content transparent about Research, Demo, and Real status.
3. Avoid performance guarantees and unsupported claims.
4. Prepare customer onboarding and VIP instructions, but do not publish invitations or payment instructions until entitlement and support flows are ready.
5. Keep signal examples clearly labelled as illustrative/research until a separately approved publishing workflow exists.

### P2 — Controlled release

1. Complete security and functional review.
2. Document environment configuration, migrations, backup/restore expectations, and rollback.
3. Verify secrets and least-privilege bindings.
4. Run pre-release checks against isolated resources.
5. Obtain explicit owner approval for each production change.
6. Deploy in a controlled window, then verify health and webhook behavior.
7. Keep a rollback path and post-deployment monitoring.

## 5. Separate strategy research track

The XAUUSD Strategy A research/Factory work remains a separate project and must not be coupled to NEXORA infrastructure releases.

- Preserve source-first rule resolution and the defined research-to-holdout workflow.
- No invented geometry, fill semantics, or execution rules.
- No canonical/live config changes without explicit approval.
- No automated production BUY/SELL decisions from AI.
- Keep the MT5 demo runner and its account/execution safeguards separate from NEXORA's Telegram product.

## 6. Immediate execution order

1. Finish and revalidate the PR #8 audit evidence update.
2. Complete remaining isolated Remote D1 transition probes.
3. Review and reconcile PR #5, #6, and #8; do not merge yet.
4. Begin the upstream template audit in a separate branch.
5. In parallel, prepare the administrator/subscription data-model design (documentation only, no production schema changes).
6. Continue isolated Worker and operational observability planning.
7. Return to public-channel polish and onboarding after access, entitlement, and delivery gates are clear.

## 7. Explicitly not authorized by this roadmap

- Production Worker deployment or replacement.
- Production D1 migrations or customer-data mutation.
- Telegram message sends, customer invitations, VIP activation, or payment collection.
- Automatic signal publication or automated account execution.
- MT5/strategy-engine integration into the NEXORA Worker.
