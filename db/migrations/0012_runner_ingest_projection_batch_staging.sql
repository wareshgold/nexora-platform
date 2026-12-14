-- Transaction-local projection insert accounting for atomic Runner receipts.
-- Staging rows exist only inside the same D1 batch as source evidence and receipt.

CREATE TABLE runner_ingest_projection_batch_staging (
  batch_id TEXT NOT NULL CHECK (length(batch_id) = 64 AND batch_id NOT GLOB '*[^a-f0-9]*'),
  byte_start INTEGER NOT NULL CHECK (byte_start >= 0),
  event_sha256 TEXT NOT NULL CHECK (length(event_sha256) = 64 AND event_sha256 NOT GLOB '*[^a-f0-9]*'),
  projection_inserted INTEGER NOT NULL CHECK (projection_inserted IN (0, 1)),
  PRIMARY KEY(batch_id, byte_start)
);

CREATE INDEX runner_ingest_projection_batch_staging_batch
  ON runner_ingest_projection_batch_staging(batch_id);

CREATE TRIGGER runner_ingest_receipt_projection_staging_reconcile
BEFORE INSERT ON runner_ingest_batch_receipts
WHEN
  (SELECT COUNT(*) FROM runner_ingest_projection_batch_staging WHERE batch_id = NEW.batch_id) <> NEW.source_accepted
  OR (SELECT COALESCE(SUM(projection_inserted), 0) FROM runner_ingest_projection_batch_staging WHERE batch_id = NEW.batch_id) <> NEW.projections_inserted
  OR NEW.projections_inserted + NEW.projections_duplicated <> NEW.source_accepted
BEGIN
  SELECT RAISE(ABORT, 'runner_ingest_projection_staging_reconciliation_failed');
END;
