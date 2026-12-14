-- Additive, research-only raw MT5 deal evidence store.
-- This migration is not permission to apply it to any shared/production D1 database.

CREATE TABLE mt5_history_deal_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL CHECK (length(server_namespace) BETWEEN 1 AND 160),
  account_fingerprint TEXT NOT NULL CHECK (length(account_fingerprint) BETWEEN 1 AND 128),
  account_currency TEXT NOT NULL CHECK (length(account_currency)=3),
  symbol_name TEXT NOT NULL CHECK (length(symbol_name) BETWEEN 1 AND 64),
  deal_ticket INTEGER NOT NULL CHECK (deal_ticket > 0),
  source_time INTEGER,
  source_time_msc INTEGER,
  raw_deal_json TEXT NOT NULL CHECK (json_valid(raw_deal_json)),
  raw_deal_sha256 TEXT NOT NULL CHECK (length(raw_deal_sha256)=64 AND raw_deal_sha256 NOT GLOB '*[^a-f0-9]*'),
  source_query_json TEXT CHECK (source_query_json IS NULL OR json_valid(source_query_json)),
  terminal_metadata_json TEXT CHECK (terminal_metadata_json IS NULL OR json_valid(terminal_metadata_json)),
  first_seen_at TEXT NOT NULL,
  UNIQUE(server_namespace,account_fingerprint,deal_ticket)
);

CREATE INDEX mt5_history_deal_evidence_symbol_time
  ON mt5_history_deal_evidence(server_namespace,account_fingerprint,symbol_name,source_time);

CREATE TABLE mt5_history_deal_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL,
  account_fingerprint TEXT NOT NULL,
  deal_ticket INTEGER NOT NULL CHECK (deal_ticket > 0),
  existing_sha256 TEXT NOT NULL CHECK (length(existing_sha256)=64 AND existing_sha256 NOT GLOB '*[^a-f0-9]*'),
  incoming_sha256 TEXT NOT NULL CHECK (length(incoming_sha256)=64 AND incoming_sha256 NOT GLOB '*[^a-f0-9]*'),
  incoming_raw_deal_json TEXT NOT NULL CHECK (json_valid(incoming_raw_deal_json)),
  reason_code TEXT NOT NULL CHECK (reason_code='CONFLICTING_DUPLICATE_PAYLOAD'),
  detected_at TEXT NOT NULL,
  UNIQUE(server_namespace,account_fingerprint,deal_ticket,incoming_sha256)
);

CREATE TRIGGER mt5_history_deal_evidence_no_update
BEFORE UPDATE ON mt5_history_deal_evidence
BEGIN
  SELECT RAISE(ABORT,'mt5_history_deal_evidence_immutable');
END;

CREATE TRIGGER mt5_history_deal_evidence_no_delete
BEFORE DELETE ON mt5_history_deal_evidence
BEGIN
  SELECT RAISE(ABORT,'mt5_history_deal_evidence_immutable');
END;

CREATE TRIGGER mt5_history_deal_conflicts_no_update
BEFORE UPDATE ON mt5_history_deal_conflicts
BEGIN
  SELECT RAISE(ABORT,'mt5_history_deal_conflicts_append_only');
END;

CREATE TRIGGER mt5_history_deal_conflicts_no_delete
BEFORE DELETE ON mt5_history_deal_conflicts
BEGIN
  SELECT RAISE(ABORT,'mt5_history_deal_conflicts_append_only');
END;
