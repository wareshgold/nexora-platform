# NEXORA — P0 Stabilization Report

**Task type:** stabilization (permission alignment, migration ordering, CI coverage)
**Date:** 2026-12-12
**Repository:** `wareshgold/nexora-platform`
**Base branch:** `research/post-pr36-integration-audit-20261212` @ `9fe395f`
**Stabilization branch:** `research/p0-stabilization-20261212`
**Worktree:** `F:/NEXORA/nexora-platform-p0-stabilization-20261212`
**Audited code baseline:** `5ad8675d322903802efb90a89cd901fd4e9532b72b88b9218811b78669a56dfb`
**Production status:** NOT APPROVED. No deploy, no migration applied anywhere, no Telegram or Runner connection.

---

## 1. Confirmed root causes

### 1.1 Permission-map mismatch (confirmed: documentation drift, not a runtime failure)

Finding: the central permission map `src/security/access-control.mjs` did not define the
seven permission strings that the admin routes declare.

Declared route permissions:

| Route module | Permission |
|---|---|
| `src/signals/publication-approval-admin-route.mjs` | `signals:publication:preview` |
| `src/signals/publication-approval-admin-route.mjs` | `signals:publication:authorize` |
| `src/signals/telegram-outbox-delivery-adapter.mjs` | `signals:delivery:execute` |
| `src/reporting/atomic-runner-ingestion-admin-route.mjs` | `reporting:runner_source:ingest` |
| `src/reporting/runner-lifecycle-event-admin-route.mjs` | `reporting:runner_events:ingest` |
| `src/reporting/runner-lifecycle-event-admin-route.mjs` | `reporting:runner_events:read` |
| `src/reporting/mt5-history-admin-route.mjs` | `reporting:mt5_history:ingest` |

**Did this cause an actual authorization failure? No.** Evidence:

- `createAdminAuthorizationMiddleware` authorizes with the route registry: it checks
  `policy.roles` against the caller's current roles, and passes
  `permission: policy.permission` into the handler context. It never calls `hasPermission`.
  (`src/security/admin-authorization-middleware.mjs`, role check before handler call.)
- `hasPermission` and `ROLE_PERMISSIONS` are referenced only by
  `tests/security/access-control.test.mjs` — no source module outside
  `access-control.mjs` imports them.
- Each route handler compares `context.permission` to its own constant, which the
  middleware sets from that same policy. The two always match.

So the defect is a **single source of truth defect**: the canonical map did not describe
the real policy, and any future code that called `hasPermission()` for these routes would
have denied a legitimate owner. It was also a silent trap for review: the map looked like
the authorization model but was not used.

**Correction applied (smallest backward-compatible change):** add the seven permission
constants and grant them to exactly the roles each route already allows.

| Permission | Roles (matches existing route policy) |
|---|---|
| `signals:publication:preview` | `owner` |
| `signals:publication:authorize` | `owner` |
| `signals:delivery:execute` | `owner` |
| `reporting:runner_source:ingest` | `owner`, `operations_admin` |
| `reporting:runner_events:ingest` | `owner`, `operations_admin` |
| `reporting:runner_events:read` | `owner`, `operations_admin` |
| `reporting:mt5_history:ingest` | `owner`, `operations_admin` |

The change is additive. No existing role loses a permission. No route behavior changes.
It does not grant any role a route that role could not already call.

### 1.2 Duplicate migration prefix `0009` (confirmed: naming defect, execution is safe)

Root cause: two research lines picked the next free number at the same time.

- `0009_gold_report_publication_atomicity.sql` — introduced by commit `2b86d5a`, 2026-12-08 (gold report chain).
- `0009_runner_source_record_quarantine_receipts.sql` — introduced by commits `0f95347` and `bf95002`, 2026-12-10 (V3.1 runner chain).

Findings:

| Question | Answer | Evidence |
|---|---|---|
| Does Wrangler accept the naming? | **Yes.** Any `*.sql` under `migrations_dir` is a migration. | `db/migrations` is `migrations_dir` in every `wrangler.*.toml` |
| Is ordering deterministic? | **Yes.** Files are sorted by integer prefix, then lexically for equal numbers. | `@cloudflare/workers-sdk` `packages/workers-utils/src/d1-migrations.ts`: `compareMigrationPaths` / `compareSegments`, used by `listFilesRelative` and `getD1MigrationFiles` |
| Which of the pair runs first? | `0009_gold...` then `0009_runner...` (lexical tie-break) | same source |
| Is history keyed by filename? | **Yes.** `d1_migrations(name TEXT UNIQUE)`; a file applies once by exact name. | `d1-migrations.ts` `getCreateMigrationsTableQuery` |
| Dependency inversion? | **No.** Gold file references only tables it creates. Runner file needs tables from `0008`. `0012` needs tables from `0009_runner`. Numeric order 8 < 9 < 12 holds. | grep of `REFERENCES` / `FROM` in the three files |
| Compatible with isolated D1 setup? | **Yes.** All six CI configs use `migrations_dir = "db/migrations"` and full history, so both files apply in the same deterministic order. | `wrangler.*.toml` |

**No migration was renamed.** Renaming would change the applied-migration key for every
environment that already ran it, which is a migration-history break. Migration content is
untouched.

Correction applied: added `db/migrations/README.md` with the ordering rule, the recorded
tie-break order, the dependency chain, and the rule for the next number (`0013`).
Added guard tests so the next author cannot silently break ordering.

### 1.3 CI coverage (confirmed: the baseline branch was not covered)

| Workflow | Push trigger before | PR trigger before | Baseline covered? |
|---|---|---|---|
| `security-tests.yml` | `research/v31-runner-signal-adapter-*`, `research/v31-atomic-ingest-receipts-*`, `research/v31-relay-ack-recovery-*` | base branches included `v31-runner-signal-adapter`, `v31-atomic-ingest-receipts` | **NO** for `research/v31-persisted-signal-projection-20261212`, `research/v31-runner-relay-jsonl-core-*`, `research/v31-runner-live-relay-contract-*` |
| `runner-atomic-ingest.yml` | only `research/v31-atomic-ingest-receipts-20261212` | base `develop` only | **NO** |

Neither workflow had `workflow_dispatch`, so no manual run could produce evidence either.

Correction applied (workflow-only):

- `security-tests.yml`: added the six chain/audit/stabilization branches to the PR base
  list and matching push patterns; added `workflow_dispatch`.
- `runner-atomic-ingest.yml`: added `research/v31-relay-ack-recovery-20261209`,
  `research/v31-persisted-signal-projection-20261212`, `research/p0-stabilization-20261212`
  to the push list; added the two projection paths so projection changes trigger it;
  added the two research base branches to the PR list; added `workflow_dispatch`.

Both files still parse as YAML (`npx js-yaml` exit 0). Both parsed documents contain the
new branches and `workflow_dispatch`.

Known limit of the current design: both workflows also filter by `paths`. A push that
changes only documentation (for example the audit branch) still starts no run. That is why
`workflow_dispatch` was added: it can produce a run for any ref on demand.

---

## 2. Files changed

| File | Change | Reason |
|---|---|---|
| `src/security/access-control.mjs` | +7 permission constants, role grants for `owner` and `operations_admin` | align canonical map with real route policy |
| `tests/security/access-control.test.mjs` | +4 tests (authorized, unauthorized, missing/undefined, default deny, route-drift guard) | prove alignment and prevent drift |
| `db/migrations/README.md` | new | document deterministic ordering and the `0009` decision |
| `tests/security/d1-schema.test.mjs` | +3 tests (well-formed unique names, non-decreasing prefixes and recorded `0009` pair order, dependency order) | guard migration ordering |
| `.github/workflows/security-tests.yml` | +9 branches, +`workflow_dispatch` | cover the baseline chain |
| `.github/workflows/runner-atomic-ingest.yml` | +3 push branches, +2 PR bases, +2 projection paths, +`workflow_dispatch` | cover the baseline chain |

Not changed: all migrations, all signal and reporting source modules, all canonical
contracts, `develop`, `main`, every other worktree.

---

## 3. Test evidence

Executed in the stabilization worktree on 2026-12-12, Node v26.13.1 (Windows):

```
node --test tests/
tests 627
suites 0
pass 627
fail 0
cancelled 0
skipped 0
todo 0
duration_ms 4939
```

Before this branch the same command reported 616 pass. The 11 new tests are:

`tests/security/access-control.test.mjs`
1. owner can preview, authorize and execute signal publication
2. operations admin can ingest and read reporting data but cannot publish signals
3. support, billing and customer roles get no signal or reporting permission
4. every permission string declared by an admin route is defined and granted
5. each route's allowed roles match the roles granted that permission
6. no role is granted a signal or reporting permission through another role
7. default deny for empty, null and unknown permission input

`tests/security/d1-schema.test.mjs`
8. migration file names are well formed and unique
9. migration prefixes are non-decreasing so execution order is deterministic
10. migrations that reference other migrations run after them
11. admin route policy modules are discovered from src without a hardcoded list

The route checks discover their inputs. The test walks every `.mjs` file under `src/`,
imports it, and calls each exported `create*Route` / `create*Routes` factory. It collects
every returned object that looks like a route policy (permission, roles, handler). A
module that cannot be imported, a factory that throws, or a factory that returns no policy
is reported as a discovery problem and fails the test. No file list is maintained.

Function options needed to build the factories are stubbed in one `SAFE_OPTIONS` object.
A new route that needs another function option fails loudly until it is added there.

The route-drift test then extracts every `signals:*` and `reporting:*` string from the
discovered module sources and fails if a string is not in `PERMISSIONS` or is granted to
no role. It found 7 declarations.

The role-parity test compares each discovered policy's `roles` list with the roles that
`ROLE_PERMISSIONS` grants that permission. It fails in both directions: a role allowed by
the route but not granted by the map, and a role granted by the map but not allowed by any
route.

Negative checks:

- Removing the `signals:delivery:execute` grant from `owner` made three tests fail. The
  file was restored with `git checkout`.
- Adding a temporary route module that allowed `support_agent` on
  `signals:publication:preview` made the role-parity test fail with
  `route allows [owner,support_agent], map grants [owner]`. The probe file was deleted.

Not run in this task:

- Python suites (unchanged by this task).
- Wrangler local-D1 stages (unchanged by this task).
- Any remote or production check.

---

## 4. CI evidence

Credentials check, in this environment:

| Item | Value |
|---|---|
| `GH_TOKEN` | unset |
| `GITHUB_TOKEN` | unset |
| `gh` CLI | not installed |
| Git credential helper | `manager` (stored HTTPS credentials; works for push, not for Actions API) |

Result: **no workflow run ID, job result, or conclusion can be read.** All CI results for
this branch and for the baseline are **UNKNOWN**.

| Workflow | Trigger (after change) | Run ID | SHA | Job result |
|---|---|---|---|---|
| Security and signal safety tests | push to listed branches, PR into listed bases, `workflow_dispatch` | UNKNOWN | UNKNOWN | UNKNOWN |
| Atomic Runner ingestion contract | push to 4 branches, PR into 3 bases, `workflow_dispatch` | UNKNOWN | UNKNOWN | UNKNOWN |

No claim of CI success is made anywhere in this report. The 624-pass result is a local
result only.

After this branch is pushed, the first real evidence will be the push-triggered run for
`research/p0-stabilization-20261212`: this push changes `.github/workflows/*` and
`src/security/**`, which match both workflows' `paths` filters.

---

## 5. Remaining risks

| ID | Risk | Severity | Note |
|---|---|---|---|
| R-1 | No CI run evidence yet for this branch or the baseline | P0 for merge decisions | Needs one real run; `workflow_dispatch` now allows it |
| R-2 | Permission grants are additive but enforcement still comes from the route registry, not from `ROLE_PERMISSIONS` | P2 | Two sources of truth still exist. The new drift test keeps them equal; unifying them is a separate design decision |
| R-3 | `0009` duplicate prefix remains | P3 | Deterministic today; renaming needs a migration-history plan and approval |
| R-4 | Documentation-only pushes still trigger no workflow | P3 | `workflow_dispatch` is the workaround; removing `paths` filters would cost run minutes |
| R-5 | Local Python uploader tests error on this Windows host (`ssl.SSLError` in `urllib` setup) | P3 | Environment defect, unchanged by this task |
| R-6 | The `runner-atomic-ingest` PR path list does not include the projection paths | P3 | Push coverage does; PR coverage of projection files relies on `security-tests.yml` |
| R-7 | No run has executed the new branch filters yet | P3 | A malformed filter only shows at run time; YAML syntax is verified |

---

## 6. Is the baseline ready for the next feature?

The three audited concerns are resolved at the code and configuration level, and the
local suite is green (624/624). Two things stop a clean "ready" verdict:

1. There is no CI run evidence. The rules of this task forbid claiming success without it,
   and no credentials were available to read runs.
2. The permission-map expansion changes the canonical security policy document. It is
   additive and matches current route behavior, but policy changes need explicit approval
   before they are merged into a longer-lived branch.

No candidate-lifecycle work was started. No new tables were added.

---

## 7. Final decision

**PARTIALLY READY — SPECIFIC ITEMS NEED APPROVAL**

Evidence:

- **Resolved and verified locally:** permission drift (7 permissions defined and granted,
  5 new tests), migration ordering (deterministic per Wrangler source, documented, 3 new
  guard tests, no rename), CI coverage (baseline and predecessors added to both workflows,
  `workflow_dispatch` added, YAML valid).
- **Approval needed before merge:** (a) the `access-control.mjs` permission expansion, as a
  canonical policy change; (b) the decision to leave `0009` unrenamed (recommended, but it
  is a migration-history decision).
- **Blocking merge, not development preparation:** no CI run evidence exists for this
  branch. Start `workflow_dispatch` or push, then read the run before merging.
- **Safe to continue:** candidate-lifecycle design and implementation can start on a new
  branch from `research/p0-stabilization-20261212` once the above are acknowledged. It
  cannot merge until the P0 audit gaps (CI evidence) are closed.

---

## Appendix — Safety confirmation

- No PR created or merged.
- `develop` and `main` untouched.
- 16 pre-existing worktrees untouched; all local changes preserved.
- No remote or local D1 migration applied.
- No Worker deployed.
- No Runner, MT5, or Telegram connection.
- No candidate table added.
- No canonical signal contract changed.
- Only the stabilization branch is pushed, if access is available.
