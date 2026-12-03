# NEXORA Upstream Security Remediation Plan

**Status:** Proposed — no implementation authorized  
**Baseline:** Upstream commit `43f8936393ec4bbc06a9e7fb3e267eed766a3541`  
**Production boundary:** Existing `nexora-assistant` Worker remains unchanged.

## 1. Release decision

The upstream template is not suitable for direct adoption. The next viable path is a controlled rebuild/adaptation on an isolated feature branch after source review and security design approval.

Do not copy the template wholesale. Reuse individual components only after their source, license, tests, and NEXORA fit are reviewed.

## 2. Work packages

### P0 — Security blockers (must be resolved before isolated functional testing)

- Remove `/promote`, its handler, `ADMIN_SECRET`, and all references.
- Add Telegram webhook secret-header validation before JSON parsing or side effects.
- Upgrade Hono to a patched supported release; add regression tests for wildcard middleware route bypass, encoded paths, and every admin route.
- Replace the two-role admin model with owner-provisioned roles and server-side permission checks.
- Remove phone-number collection and unnecessary personal data fields from registration, UI, API, and new schema.
- Add CSRF protection, Origin validation, login throttling, session revocation, and strong secret/session handling.
- Enforce payload and upload size limits; validate schemas, identifiers, timestamps, media type, and recipient count.
- Validate Telegram API HTTP status and JSON `ok` for every send method.

### P1 — Delivery correctness and operational controls

- Implement atomic scheduled-message claims/leases.
- Persist per-recipient delivery state and idempotency keys.
- Define retry/backoff, terminal failure, cancellation, and partial-delivery semantics.
- Add duplicate Telegram update handling using update IDs.
- Add concurrency, failure-injection, and recovery tests.
- Add structured, privacy-safe audit logs for privileged operations and broadcasts.

### P2 — Dependency, build, and supply-chain baseline

- Upgrade Vite from the legacy 5.4.21 line to a maintained release; validate Vue plugin compatibility.
- Preserve Wrangler >=3.114.17 if remaining on v3, or move to a supported patched release.
- Generate SBOMs and run current vulnerability scans against both lockfiles.
- Add CI for clean install, typecheck, UI build, tests, secret scanning, dependency scanning, and license report.
- Pin Node/npm and runtime versions in the project documentation and CI.
- Add a release artifact hash and dependency lockfile hash to each build record.

### P3 — Product fit and customer experience

- Keep internal Admin and customer Telegram experience separate.
- Remove irrelevant template features (group registration, phone-based onboarding, generic broadcasts) unless separately approved.
- Implement only approved NEXORA services, channels, subscription status, support, and customer access.
- Keep VIP Signals distinct from automated account execution.
- No automatic signal publication or trading integration in this phase.

## 3. Required test suites

| Suite | Minimum evidence |
|---|---|
| Webhook authentication | Missing/incorrect secret rejected; valid secret accepted; rejected requests produce no side effects |
| Authorization | Positive and negative tests for every role and every route |
| Session security | CSRF, Origin, cookie flags, expiry, revocation, brute-force throttling |
| Input validation | Invalid IDs, malformed JSON, oversized body, invalid timestamps, invalid media and target arrays rejected |
| Telegram client | HTTP failure, malformed JSON, Telegram `ok:false`, rate limit, success |
| Scheduler | Two concurrent workers, partial recipient failure, retry, cancellation, no duplicate sends |
| Privacy | No phone collection; customer data access scoped; deletion/retention behavior tested |
| Build / supply chain | Reproducible `npm ci`, typecheck, UI build, vulnerability scan, SBOM, license report |
| Deployment | Isolated Worker + isolated D1; secrets separated; smoke tests; tested rollback |

## 4. Execution sequence and gates

1. Finish static source review and update the audit register.
2. Approve the target access-control matrix and data-minimization requirements.
3. Create a dedicated implementation branch from the agreed integration base.
4. Implement P0 changes with tests; no production secrets or databases.
5. Implement P1 delivery guarantees and failure-injection tests.
6. Complete P2 dependency updates, CI, SBOM, and license review.
7. Complete P3 NEXORA-specific UI/service scope.
8. Run isolated integration tests against a separate Worker and D1 database.
9. Conduct owner review of code diff, test artifacts, threat model, and rollback.
10. Only a separate explicit owner approval can authorize any production cutover.

## 5. Non-goals and prohibited scope

- No changes to the currently deployed `nexora-assistant` Worker.
- No changes to the current Telegram webhook registration.
- No production deployment or production D1 creation.
- No MT5/SP2L integration, account credentials, automated execution, or automatic BUY/SELL generation.
- No automatic signal publishing.
- No customer phone-number collection by default.
- No bulk messaging until consent, cohort rules, approval, rate limits, and auditability are designed.

## 6. Current state

This plan is documentation only. No upstream source has been merged into NEXORA, no dependency was installed, no local build or scanner was run, and no production configuration was touched.
