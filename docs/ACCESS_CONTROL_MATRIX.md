# NEXORA Target Access-Control Matrix

**Status:** Proposed security architecture — not implemented  
**Applies to:** Future NEXORA admin/support/customer services  
**Upstream reference:** `fellarrusto/cloudflare-telegram-bot` at `43f8936393ec4bbc06a9e7fb3e267eed766a3541`

## 1. Design principles

1. Deny by default. Every route and operation must explicitly declare its required permission.
2. Authentication identifies a principal; authorization separately checks the principal's permission, scope, and resource ownership.
3. The server is authoritative. Hiding a button or tab in Vue is not an access-control boundary.
4. No self-service privilege escalation and no shared promotion codes.
5. Privileged actions require audit events and, where appropriate, step-up authentication.
6. A support role must not inherit billing, broadcast, role-management, secret-management, or deployment privileges.
7. A customer may access only their own profile, subscription status, invoices/receipts where introduced, support requests, and entitled content.
8. Telegram webhook identity, internal service identity, and human operator identity are distinct trust principals.
9. Customer trading-account credentials are out of scope and must never be collected by this bot.
10. No MT5/SP2L, automated execution, or automatic signal publishing is introduced by this matrix.

## 2. Proposed principals and roles

| Principal / role | Purpose | Grant method |
|---|---|---|
| Owner | Ultimate business and security authority | One designated owner identity, provisioned out-of-band; no self-service grant |
| Operations Admin | Routine channel, bot, and approved customer operations | Owner grant only; least privilege |
| Support Agent | Respond to support requests and view minimum customer context | Owner grant only; no role or billing administration |
| Billing Admin | Manage subscription state, payment reconciliation, and billing records | Owner grant only; no broadcast or security settings |
| Customer | Access own account and entitled customer features | Verified onboarding; no elevated permissions |
| Telegram Webhook Service | Process authenticated Telegram updates | Machine identity; webhook secret validation |
| Internal Job Service | Scheduled internal tasks | Separate service identity and narrow binding permissions |
| Deployment Principal | Deploy approved releases | CI identity with scoped repository/Cloudflare permissions; not a bot role |

The upstream template currently models only `user/admin` and group `basic`. Those roles are insufficient for NEXORA's separation-of-duties requirements.

## 3. Permission matrix

Legend: **A** = allow; **O** = own resource only; **D** = deny; **G** = grant only after explicit owner approval and step-up authentication.

| Capability | Owner | Operations Admin | Support Agent | Billing Admin | Customer | Webhook / Job |
|---|---:|---:|---:|---:|---:|---:|
| View global operational dashboard | A | A | D | D | D | D |
| View minimum customer profile | A | A | A (support case scope) | A (billing scope) | O | D |
| Edit customer contact/profile fields | A | A (allowlisted fields) | D | D | O (allowlisted fields) | D |
| Suspend/reactivate customer access | A | A (reason + audit) | D | D | D | D |
| View/change subscription status | A | D | D | A | O (read-only) | D |
| Issue/refund/adjust billing records | A | D | D | A | D | D |
| Reply to an individual support request | A | A | A | D | O (own request) | D |
| Send approved service notice to a defined cohort | A | A (approval policy) | D | D | D | D |
| Send arbitrary/bulk broadcast | A | D by default | D | D | D | D |
| Create/cancel scheduled customer notice | A | A (approved templates/cohorts) | D | D | D | Job executes approved records only |
| Grant/revoke Operations Admin, Support, Billing roles | G | D | D | D | D | D |
| Change Owner identity | G (recovery process) | D | D | D | D | D |
| View/export all customer data | A (justified + audited) | D by default | D | D | D | D |
| Manage bot/webhook secrets | A (Cloudflare access control) | D | D | D | D | D |
| Change webhook URL or Worker settings | A (approved deployment process) | D | D | D | D | D |
| Deploy production Worker | G via approved CI/release | D | D | D | D | CI principal only |
| Access trading-account credentials | D | D | D | D | D | D |
| Generate production BUY/SELL decisions | D | D | D | D | D | D |

## 4. Resource-level rules

- Customer profile: `customer_id` must resolve to the authenticated customer; never trust a client-supplied Telegram ID as proof of ownership.
- Support Agent: only customers assigned to an active support case; redact phone, payment, and unrelated notes unless required.
- Billing Admin: subscription and payment records only; no access to private support content beyond billing context.
- Operations Admin: operational fields only; no role promotion, secret access, deployment access, or unrestricted export.
- Broadcasts: require an approved template, a bounded recipient cohort, preview, confirmation, idempotency key, and delivery audit.
- Scheduled notices: per-recipient delivery records, cancellation rules, and immutable actor/time metadata.
- Service principals: separate credentials and permissions; no reuse of a human administrator session.

## 5. Required authorization implementation

1. Replace the two-role model with a server-side permission map (RBAC plus resource scoping).
2. Add explicit owner provisioning and recovery; no `/promote`, shared admin secret, or self-promotion API.
3. Remove `role=admin` from ordinary user patch allowlists. Sensitive grants use a dedicated owner-only endpoint.
4. Add a central authorization guard and explicit permission declarations per route.
5. Add resource ownership checks in repositories/services, not only in UI.
6. Add session revocation, short configurable sessions, login throttling, CSRF/Origin protections, and step-up authentication for sensitive actions.
7. Add audit log events for role changes, exports, subscription changes, customer suspension, broadcasts, and deployments.
8. Add automated tests for every matrix cell, including negative tests and cross-customer access attempts.
9. Review role assignments periodically and revoke access immediately when no longer needed.

## 6. Migration from upstream model

- Existing `admin` users must not be blindly mapped to Operations Admin. Require owner review and explicit re-provisioning.
- Existing `user` users may map to Customer only after identity and account ownership are verified.
- Existing group `basic` role is not a customer role and must not grant access to customer data.
- Do not migrate phone numbers or unnecessary registration data into NEXORA.
- No migration is authorized until a data inventory, retention plan, and rollback plan are approved.

## 7. Acceptance criteria

- Every API route has an entry in an authorization inventory.
- Unauthenticated requests are rejected before business logic.
- Ordinary administrators cannot create or promote privileged accounts.
- Support and billing users cannot perform operations outside their scopes.
- A customer cannot read or modify another customer's records by changing IDs.
- Every privileged operation creates a tamper-evident audit event.
- Automated tests cover allow and deny outcomes for all roles.
- No production release occurs without owner approval and a tested rollback plan.

**Decision:** This matrix is a proposed target architecture only. It does not create roles, modify the current Worker, or authorize deployment.
