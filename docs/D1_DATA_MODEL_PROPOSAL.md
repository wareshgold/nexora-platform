# NEXORA D1 Data Model Proposal

**Status:** Design proposal only — no migration or database created  
**Purpose:** Replace the upstream bot's broad user/group/scheduled schema with a minimal NEXORA service model.

## 1. Data-minimization decisions

- Do not collect customer phone numbers by default.
- Do not store broker logins, trading passwords, API keys, or customer account credentials.
- Store Telegram identifiers as TEXT to avoid integer precision loss across JavaScript runtimes.
- Separate identity, role grants, subscriptions, support cases, audit events, webhook deduplication, and scheduled delivery.
- Do not store full payment-card data. Keep only an opaque provider reference if a billing integration is separately approved.
- Define retention and deletion rules before production data is accepted.

## 2. Proposed entities

| Table | Purpose | Sensitive fields / controls |
|---|---|---|
| `principals` | Internal/customer identity record | Telegram ID, username, display name; no phone |
| `role_assignments` | Explicit role grants | Granting actor, reason, timestamps; Owner-only grant path |
| `subscriptions` | Product entitlement state | Plan/status/provider reference; no card or broker data |
| `support_cases` | Customer support workflow | Minimal case content; assignment and access scope |
| `audit_events` | Privileged and security event history | Redacted JSON metadata; append-only application policy |
| `telegram_updates` | Webhook update idempotency | Unique Telegram update ID and processing state |
| `scheduled_notices` | Approved notices | Template/cohort reference, actor, scheduled time, state |
| `notice_deliveries` | Per-recipient delivery state | Unique notice/principal pair, attempt state, provider message ID |

## 3. Integrity requirements

- Primary keys use generated opaque IDs; never use user-controlled display names as keys.
- `role_assignments` must reference a principal and a granting actor.
- Role values must be constrained to the approved role enum.
- Subscription status and plan values must be constrained.
- Scheduled notices must use explicit state transitions and UTC timestamps.
- Per-recipient delivery must be unique for each notice/principal pair.
- Webhook update IDs must be unique; a repeated ID must not re-run side effects.
- Foreign keys and supporting indexes must be declared and exercised in migration tests.
- Sensitive tables require access only through server-side repository functions.

## 4. Proposed schema shape (illustrative, not executable migration)

```sql
CREATE TABLE principals (
  id TEXT PRIMARY KEY,
  telegram_user_id TEXT UNIQUE,
  telegram_username TEXT,
  display_name TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','active','suspended','closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE role_assignments (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(id),
  role TEXT NOT NULL CHECK (role IN ('owner','operations_admin','support_agent','billing_admin','customer')),
  granted_by TEXT NOT NULL REFERENCES principals(id),
  reason TEXT NOT NULL,
  granted_at TEXT NOT NULL,
  revoked_at TEXT
);

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY,
  principal_id TEXT NOT NULL REFERENCES principals(id),
  product_code TEXT NOT NULL,
  plan_code TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('trial','active','past_due','cancelled','expired')),
  provider_reference TEXT,
  starts_at TEXT,
  ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE telegram_updates (
  update_id INTEGER PRIMARY KEY,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('received','processing','processed','failed'))
);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY,
  actor_principal_id TEXT REFERENCES principals(id),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','failure')),
  correlation_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
```

This is only a partial schema sketch. Support, notice scheduling, delivery, indexes, deletion/retention, and concurrency semantics must be designed and migration-tested before any D1 migration is approved.

## 5. Open design decisions

- Is Telegram the only customer identity provider for the first release?
- What minimum profile fields are required for VIP channel access?
- How are subscription entitlements verified and revoked?
- What is the approved support data retention period?
- Who can view customer display names and usernames?
- How are Owner recovery and emergency access performed?
- What retention period applies to webhook update IDs and audit events?

## 6. Acceptance gates

- No phone or trading-account credential columns.
- Role grants are auditable and cannot be self-issued.
- Foreign keys and CHECK constraints pass migration tests.
- Repeated Telegram update IDs are idempotent.
- Every customer query is scoped by principal and role.
- Deletion, retention, and export behavior are documented and tested.
- No production D1 database is created as part of this proposal.
