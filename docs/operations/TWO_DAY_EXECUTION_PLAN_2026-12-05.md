# NEXORA — Two-Day Telegram Launch Execution Plan

**Planning window:** 5–6 December 2026  
**Languages:** Persian and English  
**Destinations:** Two public and two private VIP Telegram channels  
**Execution status:** Plan and isolated engineering only; no production changes authorized.

## Goal

Prepare a reliable bilingual path from public-channel discovery to VIP membership, and establish a source-bound, auditable signal publication path without changing the active Worker or generating strategy decisions.

## Day 1 — 5 December: foundations and channel readiness

### Workstream A — repository and environment
- [x] Inspect private platform repository and current branch inventory.
- [x] Confirm isolated security branch exists and production Worker is explicitly protected by repository design.
- [x] Create a dedicated branch for Telegram/VIP foundations.
- [ ] Fetch the new branch into the local review worktree.
- [ ] Run the existing Node security suite against the exact branch HEAD.
- [ ] Review remaining P0 implementation notes and CI state.

### Workstream B — channel inventory
- [ ] Verify all four channel usernames, numeric chat IDs, channel types, bot admin status, and send permissions.
- [ ] Record the verification evidence in a restricted local operations record, not in public source control.
- [ ] Verify public-to-bot onboarding links in Persian and English.
- [ ] Verify private VIP invite/approval lifecycle without issuing real invitations.
- [ ] Define a test-only destination for safe delivery checks.

### Workstream C — membership policy
- [ ] Decide subscription product names, durations, currencies, prices, and renewal rules.
- [ ] Decide payment provider and trusted confirmation mechanism.
- [ ] Decide refund, cancellation, expiry, grace-period, and revocation policy.
- [ ] Decide whether language selection is independent of entitlement or tied to a separate language product.
- [ ] Do not collect phone numbers, broker credentials, or payment-card data.

### Workstream D — signal-source mapping
- [ ] Inspect the actual local Runner and event schema read-only.
- [ ] Identify whether a source-owned signal event exists, distinct from candidate/order/deal lifecycle events.
- [ ] Record exact source fields and semantics; unresolved fields stay unresolved.
- [ ] Do not wire deal-notification events as new signals.
- [ ] Do not enable a production machine-to-machine endpoint.

## Day 2 — 6 December: bilingual presentation and end-to-end isolated checks

### Workstream E — publishing content
- [ ] Review and owner-approve the bilingual launch pack.
- [ ] Prepare channel descriptions, pinned welcome messages, service explanation, risk disclosure, FAQ, and membership CTA.
- [ ] Prepare a public content calendar and a VIP sample template clearly marked as a non-actionable mock.
- [ ] Verify Persian RTL rendering and English typography on Telegram clients.
- [ ] Publish only after explicit approval; no actual post is authorized by this plan.

### Workstream F — isolated technical validation
- [ ] Implement only the minimum required route integration in a separate Worker environment after P0 review.
- [ ] Keep production webhook, Worker, D1, bot token, and channel membership unchanged.
- [ ] Test invalid webhook/machine credentials, oversized payload, malformed schema, duplicate event, unknown destination, and language-value parity.
- [ ] Test Telegram provider acceptance followed by local persistence failure; document at-least-once duplicate risk.
- [ ] Verify kill switch and rollback before any release proposal.

## Exit criteria

- Four channel destinations are identified and permission-checked.
- Membership policy decisions are documented; no ambiguous payment or expiry behavior remains.
- Source event mapping is evidenced or explicitly remains blocked.
- Persian and English content is reviewed and consistent.
- Security and deterministic tests pass on the exact branch commit.
- No production change is made without separate explicit approval.

## Explicit non-goals

- No production Worker deployment or webhook reconfiguration.
- No production D1 migration or customer data import.
- No actual payment collection or VIP invite issuance.
- No MT5 connection, order action, runner restart, or trade management.
- No AI-generated BUY/SELL decisions.
- No unverified performance claims or profit guarantees.
