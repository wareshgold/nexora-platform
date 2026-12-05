-- NEXORA signal publication outbox.
-- Isolated engineering migration only. Do not apply to the active Worker or any
-- production/shared D1 database without separate review and explicit approval.

PRAGMA foreign_keys = ON;

CREATE TABLE signal_publication_events (
  id TEXT PRIMARY KEY NOT NULL,
  source_system TEXT NOT NULL CHECK (length(trim(source_system)) BETWEEN 1 AND 80),
  source_version TEXT NOT NULL CHECK (length(trim(source_version)) BETWEEN 1 AND 120),
  source_event_id TEXT NOT NULL CHECK (length(trim(source_event_id)) BETWEEN 1 AND 200),
  payload_json TEXT NOT NULL CHECK (json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK (
    length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'
  ),
  created_at TEXT NOT NULL,
  UNIQUE(source_system, source_version, source_event_id)
);

CREATE TABLE signal_publication_deliveries (
  id TEXT PRIMARY KEY NOT NULL,
  signal_id TEXT NOT NULL REFERENCES signal_publication_events(id) ON DELETE RESTRICT,
  destination_key TEXT NOT NULL CHECK (
    destination_key IN ('PUBLIC_FA','VIP_FA','PUBLIC_EN','VIP_EN')
  ),
  idempotency_key TEXT NOT NULL UNIQUE CHECK (length(idempotency_key) = 83),
  status TEXT NOT NULL DEFAULT 'RESERVED' CHECK (
    status IN (
      'RESERVED','SENDING','SENT','FAILED_RETRYABLE',
      'FAILED_TERMINAL','UNKNOWN','QUARANTINED'
    )
  ),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  lease_token TEXT,
  lease_expires_at TEXT,
  next_retry_at TEXT,
  telegram_message_id TEXT,
  last_error_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sent_at TEXT,
  UNIQUE(signal_id, destination_key),
  CHECK (
    (status = 'SENDING' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
    OR (status <> 'SENDING' AND lease_token IS NULL AND lease_expires_at IS NULL)
  ),
  CHECK (
    status <> 'SENT' OR (telegram_message_id IS NOT NULL AND sent_at IS NOT NULL)
  )
);

CREATE INDEX signal_publication_deliveries_claim
  ON signal_publication_deliveries(status, next_retry_at, lease_expires_at);

CREATE INDEX signal_publication_deliveries_signal
  ON signal_publication_deliveries(signal_id, destination_key);
