-- Immutable, research-only evidence for the Runner's structured lifecycle event stream.
-- Additive migration. This does not enable a Worker route or authorize remote D1 application.

CREATE TABLE runner_lifecycle_event_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL CHECK (length(server_namespace) BETWEEN 1 AND 160),
  account_fingerprint TEXT NOT NULL CHECK (length(account_fingerprint) BETWEEN 1 AND 128),
  symbol_name TEXT NOT NULL CHECK (length(symbol_name) BETWEEN 1 AND 64),
  event_type TEXT NOT NULL CHECK (length(event_type) BETWEEN 1 AND 80),
  source_ts_utc TEXT,
  signal_id TEXT,
  order_ticket INTEGER CHECK (order_ticket IS NULL OR order_ticket > 0),
  position_ticket INTEGER CHECK (position_ticket IS NULL OR position_ticket > 0),
  deal_ticket INTEGER CHECK (deal_ticket IS NULL OR deal_ticket > 0),
  event_sha256 TEXT NOT NULL CHECK (length(event_sha256)=64 AND event_sha256 NOT GLOB '*[^a-f0-9]*'),
  raw_event_json TEXT NOT NULL CHECK (json_valid(raw_event_json)),
  first_seen_at TEXT NOT NULL,
  UNIQUE(server_namespace,account_fingerprint,event_sha256)
);

CREATE INDEX runner_lifecycle_event_signal
  ON runner_lifecycle_event_evidence(server_namespace,account_fingerprint,signal_id);
CREATE INDEX runner_lifecycle_event_order
  ON runner_lifecycle_event_evidence(server_namespace,account_fingerprint,order_ticket);
CREATE INDEX runner_lifecycle_event_position
  ON runner_lifecycle_event_evidence(server_namespace,account_fingerprint,position_ticket);
CREATE INDEX runner_lifecycle_event_deal
  ON runner_lifecycle_event_evidence(server_namespace,account_fingerprint,deal_ticket);
CREATE INDEX runner_lifecycle_event_symbol_time
  ON runner_lifecycle_event_evidence(server_namespace,account_fingerprint,symbol_name,source_ts_utc);

CREATE TABLE runner_lifecycle_event_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL,
  account_fingerprint TEXT NOT NULL,
  event_sha256 TEXT NOT NULL,
  existing_raw_event_json TEXT NOT NULL CHECK (json_valid(existing_raw_event_json)),
  incoming_raw_event_json TEXT NOT NULL CHECK (json_valid(incoming_raw_event_json)),
  reason_code TEXT NOT NULL CHECK (reason_code='EVENT_HASH_PAYLOAD_MISMATCH'),
  detected_at TEXT NOT NULL,
  UNIQUE(server_namespace,account_fingerprint,event_sha256,incoming_raw_event_json)
);

CREATE TRIGGER runner_lifecycle_event_evidence_no_update
BEFORE UPDATE ON runner_lifecycle_event_evidence
BEGIN
  SELECT RAISE(ABORT,'runner_lifecycle_event_evidence_immutable');
END;
CREATE TRIGGER runner_lifecycle_event_evidence_no_delete
BEFORE DELETE ON runner_lifecycle_event_evidence
BEGIN
  SELECT RAISE(ABORT,'runner_lifecycle_event_evidence_immutable');
END;
CREATE TRIGGER runner_lifecycle_event_conflicts_no_update
BEFORE UPDATE ON runner_lifecycle_event_conflicts
BEGIN
  SELECT RAISE(ABORT,'runner_lifecycle_event_conflicts_append_only');
END;
CREATE TRIGGER runner_lifecycle_event_conflicts_no_delete
BEFORE DELETE ON runner_lifecycle_event_conflicts
BEGIN
  SELECT RAISE(ABORT,'runner_lifecycle_event_conflicts_append_only');
END;
