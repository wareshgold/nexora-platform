# NEXORA Development Plan

## Phase 0 — Repository and safety baseline

- [x] Create private repository.
- [x] Establish `main` and `develop` branches.
- [x] Add secret-safe ignore rules and initial security documentation.
- [ ] Verify local Git and repository hash compatibility.
- [ ] Establish a reproducible local working copy.

## Phase 1 — Upstream template audit

- [ ] Record exact upstream repository URL, commit, and license.
- [ ] Review all application routes, Telegram handlers, authentication, authorization, database schema, and UI build configuration.
- [ ] Identify phone-number collection and remove it unless a separately approved product requirement exists.
- [ ] Remove or redesign unsafe privilege-escalation paths.
- [ ] Verify webhook secret validation and request handling.
- [ ] Review dependencies and install/build scripts.
- [ ] Produce an adoption decision before copying template code into the platform.

## Phase 2 — Isolated development environment

- [ ] Create a separate non-production Worker.
- [ ] Configure isolated D1 resources only after schema review.
- [ ] Add environment-specific secrets without committing them.
- [ ] Test Telegram commands, menus, and admin access.
- [ ] Verify the existing production Worker remains unchanged.

## Phase 3 — Admin and subscription foundations

- [ ] Implement least-privilege administrator authentication.
- [ ] Define user and subscription data model.
- [ ] Add audit events for administrative changes.
- [ ] Minimize personal data collection and retention.
- [ ] Test access control and failure paths.

## Phase 4 — Controlled release

- [ ] Complete security and functional review.
- [ ] Document migration and rollback.
- [ ] Obtain explicit owner approval.
- [ ] Deploy through a controlled release process.
- [ ] Verify health and Telegram webhook behavior.

## Deferred / separately authorized

- MT5 or SP2L connectivity.
- Automatic signal publication.
- Automated account execution.
- Customer account credential handling.
- Public website or paid customer-facing Mini App.

These items are not authorized by the current repository bootstrap.
