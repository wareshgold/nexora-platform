-- Durable, append-only source-record evidence, quarantine, and complete batch receipts.
-- Research branch only. This migration does not enable a Worker route or authorize remote D1 use.

CREATE TABLE runner_source_record_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL CHECK (length(server_namespace) BETWEEN 1 AND 160),
  account_fingerprint TEXT NOT NULL CHECK (length(account_fingerprint) BETWEEN 1 AND 128),
  source_identity TEXT NOT NULL CHECK (length(source_identity) BETWEEN 1 AND 256),
  framing_mode TEXT NOT NULL CHECK (framing_mode = 'JSONL'),
  byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
  byte_end INTEGER NOT NULL CHECK (byte_end > byte_start),
  raw_record_bytes BLOB NOT NULL CHECK (typeof(raw_record_bytes) = 'blob' AND length(raw_record_bytes) = byte_end - byte_start),
  raw_record_sha256 TEXT NOT NULL CHECK (length(raw_record_sha256) = 64 AND raw_record_sha256 NOT GLOB '*[^a-f0-9]*'),
  event_type TEXT CHECK (event_type IS NULL OR length(event_type) BETWEEN 1 AND 80),
  disposition TEXT NOT NULL CHECK (disposition IN ('ACCEPTED_PROJECTION','QUARANTINED')),
  projection_evidence_id INTEGER REFERENCES runner_lifecycle_event_evidence(id),
  batch_id TEXT NOT NULL CHECK (length(batch_id) = 64 AND batch_id NOT GLOB '*[^a-f0-9]*'),
  first_seen_at TEXT NOT NULL,
  CHECK (
    (disposition = 'ACCEPTED_PROJECTION' AND projection_evidence_id IS NOT NULL)
    OR
    (disposition = 'QUARANTINED' AND projection_evidence_id IS NULL)
  ),
  UNIQUE(server_namespace, account_fingerprint, source_identity, byte_start, byte_end)
);

CREATE INDEX runner_source_record_source_range
  ON runner_source_record_evidence(server_namespace, account_fingerprint, source_identity, byte_start, byte_end);
CREATE INDEX runner_source_record_batch
  ON runner_source_record_evidence(batch_id);

CREATE TABLE runner_source_record_quarantine (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_record_id INTEGER NOT NULL UNIQUE
    REFERENCES runner_source_record_evidence(id),
  reason_code TEXT NOT NULL CHECK (length(reason_code) BETWEEN 1 AND 96),
  reason_detail_json TEXT CHECK (reason_detail_json IS NULL OR json_valid(reason_detail_json)),
  quarantined_at TEXT NOT NULL
);

CREATE TABLE runner_ingest_batch_receipts (
  batch_id TEXT PRIMARY KEY CHECK (length(batch_id) = 64 AND batch_id NOT GLOB '*[^a-f0-9]*'),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  server_namespace TEXT NOT NULL CHECK (length(server_namespace) BETWEEN 1 AND 160),
  account_fingerprint TEXT NOT NULL CHECK (length(account_fingerprint) BETWEEN 1 AND 128),
  source_identity TEXT NOT NULL CHECK (length(source_identity) BETWEEN 1 AND 256),
  framing_mode TEXT NOT NULL CHECK (framing_mode = 'JSONL'),
  byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
  byte_end INTEGER NOT NULL CHECK (byte_end > byte_start),
  source_received INTEGER NOT NULL CHECK (source_received > 0),
  source_accepted INTEGER NOT NULL CHECK (source_accepted >= 0),
  source_quarantined INTEGER NOT NULL CHECK (source_quarantined >= 0),
  source_records_inserted INTEGER NOT NULL CHECK (source_records_inserted >= 0),
  source_records_duplicated INTEGER NOT NULL CHECK (source_records_duplicated >= 0),
  projections_inserted INTEGER NOT NULL CHECK (projections_inserted >= 0),
  projections_duplicated INTEGER NOT NULL CHECK (projections_duplicated >= 0),
  quarantines_inserted INTEGER NOT NULL CHECK (quarantines_inserted >= 0),
  quarantines_duplicated INTEGER NOT NULL CHECK (quarantines_duplicated >= 0),
  conflicts INTEGER NOT NULL DEFAULT 0 CHECK (conflicts = 0),
  committed_at TEXT NOT NULL,
  CHECK (source_received = source_accepted + source_quarantined),
  CHECK (source_records_inserted + source_records_duplicated = source_received),
  CHECK (projections_inserted + projections_duplicated = source_accepted),
  CHECK (quarantines_inserted + quarantines_duplicated = source_quarantined),
  UNIQUE(server_namespace, account_fingerprint, source_identity, byte_start, byte_end)
);

CREATE TABLE runner_source_record_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_namespace TEXT NOT NULL,
  account_fingerprint TEXT NOT NULL,
  source_identity TEXT NOT NULL,
  byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
  byte_end INTEGER NOT NULL CHECK (byte_end > byte_start),
  existing_sha256 TEXT NOT NULL CHECK (length(existing_sha256) = 64),
  incoming_sha256 TEXT NOT NULL CHECK (length(incoming_sha256) = 64),
  incoming_raw_record_bytes BLOB NOT NULL CHECK (typeof(incoming_raw_record_bytes) = 'blob'),
  batch_id TEXT NOT NULL CHECK (length(batch_id) = 64),
  reason_code TEXT NOT NULL CHECK (reason_code = 'SOURCE_RANGE_PAYLOAD_MISMATCH'),
  detected_at TEXT NOT NULL,
  UNIQUE(server_namespace, account_fingerprint, source_identity, byte_start, byte_end, incoming_sha256)
);

CREATE TABLE runner_ingest_batch_conflicts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  batch_id TEXT NOT NULL CHECK (length(batch_id) = 64),
  existing_payload_sha256 TEXT NOT NULL CHECK (length(existing_payload_sha256) = 64),
  incoming_payload_sha256 TEXT NOT NULL CHECK (length(incoming_payload_sha256) = 64),
  incoming_source_identity TEXT NOT NULL,
  incoming_byte_start INTEGER NOT NULL CHECK (incoming_byte_start >= 0),
  incoming_byte_end INTEGER NOT NULL CHECK (incoming_byte_end > incoming_byte_start),
  reason_code TEXT NOT NULL CHECK (reason_code = 'BATCH_ID_PAYLOAD_MISMATCH'),
  detected_at TEXT NOT NULL,
  UNIQUE(batch_id, incoming_payload_sha256)
);

CREATE TRIGGER runner_source_record_evidence_no_update
BEFORE UPDATE ON runner_source_record_evidence
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_evidence_immutable');
END;
CREATE TRIGGER runner_source_record_evidence_no_delete
BEFORE DELETE ON runner_source_record_evidence
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_evidence_immutable');
END;
CREATE TRIGGER runner_source_record_quarantine_no_update
BEFORE UPDATE ON runner_source_record_quarantine
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_quarantine_append_only');
END;
CREATE TRIGGER runner_source_record_quarantine_no_delete
BEFORE DELETE ON runner_source_record_quarantine
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_quarantine_append_only');
END;
CREATE TRIGGER runner_ingest_batch_receipts_no_update
BEFORE UPDATE ON runner_ingest_batch_receipts
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_batch_receipts_immutable');
END;
CREATE TRIGGER runner_ingest_batch_receipts_no_delete
BEFORE DELETE ON runner_ingest_batch_receipts
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_batch_receipts_immutable');
END;
CREATE TRIGGER runner_source_record_conflicts_no_update
BEFORE UPDATE ON runner_source_record_conflicts
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_conflicts_append_only');
END;
CREATE TRIGGER runner_source_record_conflicts_no_delete
BEFORE DELETE ON runner_source_record_conflicts
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_conflicts_append_only');
END;
CREATE TRIGGER runner_ingest_batch_conflicts_no_update
BEFORE UPDATE ON runner_ingest_batch_conflicts
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_batch_conflicts_append_only');
END;
CREATE TRIGGER runner_ingest_batch_conflicts_no_delete
BEFORE DELETE ON runner_ingest_batch_conflicts
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_batch_conflicts_append_only');
END;

-- A source byte range may be represented only once; overlapping records are never accepted.
CREATE TRIGGER runner_source_record_no_overlap
BEFORE INSERT ON runner_source_record_evidence
WHEN EXISTS (
  SELECT 1 FROM runner_source_record_evidence existing
  WHERE existing.server_namespace = NEW.server_namespace
    AND existing.account_fingerprint = NEW.account_fingerprint
    AND existing.source_identity = NEW.source_identity
    AND existing.byte_start < NEW.byte_end
    AND existing.byte_end > NEW.byte_start
)
BEGIN
  SELECT RAISE(ABORT, 'runner_source_record_range_overlap');
END;

-- A complete receipt proves every record in its byte range has exactly one durable disposition.
CREATE TRIGGER runner_ingest_batch_receipt_reconcile
BEFORE INSERT ON runner_ingest_batch_receipts
WHEN
  (SELECT COUNT(*) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id) <> NEW.source_received
  OR (SELECT COUNT(*) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id AND disposition = 'ACCEPTED_PROJECTION') <> NEW.source_accepted
  OR (SELECT COUNT(*) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id AND disposition = 'QUARANTINED') <> NEW.source_quarantined
  OR (SELECT COUNT(*) FROM runner_source_record_evidence r
      JOIN runner_source_record_quarantine q ON q.source_record_id = r.id
      WHERE r.batch_id = NEW.batch_id) <> NEW.source_quarantined
  OR (SELECT MIN(byte_start) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id) <> NEW.byte_start
  OR (SELECT MAX(byte_end) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id) <> NEW.byte_end
  OR (SELECT COALESCE(SUM(byte_end - byte_start), 0) FROM runner_source_record_evidence WHERE batch_id = NEW.batch_id) <> NEW.byte_end - NEW.byte_start
  OR (
    NOT EXISTS (
      SELECT 1 FROM runner_ingest_batch_receipts prior
      WHERE prior.server_namespace = NEW.server_namespace
        AND prior.account_fingerprint = NEW.account_fingerprint
        AND prior.source_identity = NEW.source_identity
    ) AND NEW.byte_start <> 0
  )
  OR (
    EXISTS (
      SELECT 1 FROM runner_ingest_batch_receipts prior
      WHERE prior.server_namespace = NEW.server_namespace
        AND prior.account_fingerprint = NEW.account_fingerprint
        AND prior.source_identity = NEW.source_identity
    ) AND NEW.byte_start <> (
      SELECT MAX(prior.byte_end) FROM runner_ingest_batch_receipts prior
      WHERE prior.server_namespace = NEW.server_namespace
        AND prior.account_fingerprint = NEW.account_fingerprint
        AND prior.source_identity = NEW.source_identity
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_batch_receipt_reconciliation_failed');
END;
