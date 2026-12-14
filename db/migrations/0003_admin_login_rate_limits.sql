-- Isolated Admin login throttling.
-- Apply only after migrations 0001 and 0002 in a newly-created test D1 database.
-- Never apply to the active Worker database without separate review and approval.

CREATE TABLE admin_login_rate_limits (
  key_hash TEXT PRIMARY KEY NOT NULL CHECK (length(key_hash) = 64),
  window_started_at TEXT NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0),
  blocked_until TEXT,
  updated_at TEXT NOT NULL
);

CREATE INDEX admin_login_rate_limits_blocked_until
  ON admin_login_rate_limits(blocked_until);
