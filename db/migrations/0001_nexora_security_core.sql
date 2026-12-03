-- NEXORA isolated security-core migration proposal.
-- Do not apply to any production or shared D1 database without review/approval.

PRAGMA foreign_keys = ON;

CREATE TABLE principals (
  id TEXT PRIMARY KEY NOT NULL,
  telegram_user_id TEXT UNIQUE,
  telegram_username TEXT,
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','active','suspended','closed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);


CREATE TABLE sessions (
  session_id_hash TEXT PRIMARY KEY NOT NULL CHECK (length(session_id_hash) = 64),
  principal_id TEXT NOT NULL REFERENCES principals(id),
  csrf_token_hash TEXT NOT NULL CHECK (length(csrf_token_hash) = 64),
  auth_level TEXT NOT NULL DEFAULT 'standard' CHECK (auth_level IN ('standard','step_up')),
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  step_up_at TEXT
);
CREATE INDEX sessions_principal_active ON sessions(principal_id, revoked_at, expires_at);
CREATE INDEX sessions_expiry ON sessions(expires_at, revoked_at);

CREATE TABLE role_assignments (
  id TEXT PRIMARY KEY NOT NULL,
  principal_id TEXT NOT NULL REFERENCES principals(id),
  role TEXT NOT NULL CHECK (role IN (
    'owner','operations_admin','support_agent','billing_admin','customer','deployment_service'
  )),
  granted_by TEXT NOT NULL REFERENCES principals(id),
  reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  granted_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE UNIQUE INDEX role_assignments_one_active_role
  ON role_assignments(principal_id, role) WHERE revoked_at IS NULL;
CREATE INDEX role_assignments_principal_active
  ON role_assignments(principal_id, revoked_at);

CREATE TABLE subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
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
CREATE INDEX subscriptions_principal_status ON subscriptions(principal_id, status);

CREATE TABLE support_cases (
  id TEXT PRIMARY KEY NOT NULL,
  customer_principal_id TEXT NOT NULL REFERENCES principals(id),
  assigned_principal_id TEXT REFERENCES principals(id),
  status TEXT NOT NULL CHECK (status IN ('open','pending_customer','resolved','closed')),
  subject TEXT NOT NULL CHECK (length(trim(subject)) BETWEEN 1 AND 160),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);
CREATE INDEX support_cases_customer_status ON support_cases(customer_principal_id, status);
CREATE INDEX support_cases_assignee_status ON support_cases(assigned_principal_id, status);

CREATE TABLE audit_events (
  id TEXT PRIMARY KEY NOT NULL,
  actor_principal_id TEXT REFERENCES principals(id),
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('success','denied','failure')),
  correlation_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX audit_events_created_at ON audit_events(created_at);
CREATE INDEX audit_events_actor_created ON audit_events(actor_principal_id, created_at);

CREATE TABLE telegram_updates (
  update_id INTEGER PRIMARY KEY NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing','processed','failed_retryable','failed_terminal')),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts > 0),
  lease_token TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  error_code TEXT,
  received_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  processed_at TEXT,
  CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR status <> 'processing'
  )
);
CREATE INDEX telegram_updates_retry
  ON telegram_updates(status, next_retry_at, lease_expires_at);

CREATE TABLE scheduled_notices (
  id TEXT PRIMARY KEY NOT NULL,
  created_by TEXT NOT NULL REFERENCES principals(id),
  kind TEXT NOT NULL CHECK (kind IN ('text','photo','audio')),
  text_body TEXT,
  file_id TEXT,
  scheduled_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued','processing','partial','sent','failed','cancelled')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (kind = 'text' OR (file_id IS NOT NULL AND length(file_id) > 0))
);
CREATE INDEX scheduled_notices_due ON scheduled_notices(status, scheduled_at);

CREATE TABLE notice_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  notice_id TEXT NOT NULL REFERENCES scheduled_notices(id) ON DELETE CASCADE,
  recipient_principal_id TEXT NOT NULL REFERENCES principals(id),
  recipient_telegram_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('processing','sent','failed_retryable','failed_terminal')),
  attempts INTEGER NOT NULL DEFAULT 1 CHECK (attempts > 0),
  lease_token TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  provider_message_id TEXT,
  error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE(notice_id, recipient_principal_id),
  CHECK (
    (status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR status <> 'processing'
  )
);
CREATE INDEX notice_deliveries_retry
  ON notice_deliveries(notice_id, status, next_retry_at, lease_expires_at);
CREATE INDEX notice_deliveries_recipient
  ON notice_deliveries(recipient_principal_id, created_at);

-- Deliberately absent: phone numbers, broker credentials, trading passwords,
-- API keys, raw payment-card data, and arbitrary free-form customer notes.
