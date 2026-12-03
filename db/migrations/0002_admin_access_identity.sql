-- Isolated Admin identity mapping for Cloudflare Access + NEXORA authorization.
-- Apply only to a newly-created, isolated NEXORA D1 database after migration 0001.
-- Never apply to the active Worker database without separate review and approval.

CREATE TABLE admin_access_identities (
  email TEXT PRIMARY KEY NOT NULL COLLATE NOCASE
    CHECK (length(trim(email)) BETWEEN 3 AND 254),
  principal_id TEXT NOT NULL UNIQUE REFERENCES principals(id),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active','revoked')),
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES principals(id),
  revoked_at TEXT
);

CREATE INDEX admin_access_identities_principal_status
  ON admin_access_identities(principal_id, status);
