-- Isolated, synthetic-first atomic gold report publication + supersession ledger.
-- Do not apply to shared/production D1 without independent review and explicit approval.

CREATE TABLE gold_report_revision_records (
  report_id TEXT PRIMARY KEY NOT NULL,
  report_digest TEXT NOT NULL CHECK(length(report_digest)=64 AND report_digest NOT GLOB '*[^a-f0-9]*'),
  publication_status TEXT NOT NULL CHECK(publication_status IN ('CURRENT_AT_PUBLICATION','UNPUBLISHED_CANDIDATE','SUPERSEDED')),
  review_status TEXT NOT NULL CHECK(review_status IN ('UNDER_REVIEW','CLEAR','NOT_REVIEWED')),
  prior_report_id TEXT,
  prior_report_digest TEXT,
  created_at_utc TEXT NOT NULL,
  CHECK ((prior_report_id IS NULL AND prior_report_digest IS NULL) OR
         (prior_report_id IS NOT NULL AND prior_report_digest IS NOT NULL))
);

CREATE TABLE gold_report_publication_receipts (
  receipt_id TEXT PRIMARY KEY NOT NULL,
  candidate_id TEXT NOT NULL UNIQUE REFERENCES gold_report_revision_records(report_id) ON DELETE RESTRICT,
  candidate_content_digest TEXT NOT NULL CHECK(length(candidate_content_digest)=64 AND candidate_content_digest NOT GLOB '*[^a-f0-9]*'),
  validation_digest TEXT NOT NULL CHECK(length(validation_digest)=64 AND validation_digest NOT GLOB '*[^a-f0-9]*'),
  authorization_id TEXT NOT NULL UNIQUE,
  delivery_id TEXT NOT NULL,
  attempt_id TEXT NOT NULL,
  destination_key TEXT NOT NULL CHECK(destination_key IN ('PUBLIC_FA','PUBLIC_EN','VIP_FA','VIP_EN')),
  rendered_payload_sha256 TEXT NOT NULL CHECK(length(rendered_payload_sha256)=64 AND rendered_payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  telegram_chat_id TEXT NOT NULL,
  telegram_message_id INTEGER NOT NULL CHECK(telegram_message_id>0),
  telegram_date INTEGER NOT NULL CHECK(telegram_date>0),
  response_body_sha256 TEXT NOT NULL CHECK(length(response_body_sha256)=64 AND response_body_sha256 NOT GLOB '*[^a-f0-9]*'),
  response_received_at_utc TEXT NOT NULL,
  receipt_binding_digest TEXT NOT NULL CHECK(length(receipt_binding_digest)=64 AND receipt_binding_digest NOT GLOB '*[^a-f0-9]*'),
  storage_record_id TEXT NOT NULL,
  storage_commit_id TEXT NOT NULL,
  storage_evidence_digest TEXT NOT NULL CHECK(length(storage_evidence_digest)=64 AND storage_evidence_digest NOT GLOB '*[^a-f0-9]*'),
  stored_at_utc TEXT NOT NULL,
  publication_digest TEXT NOT NULL CHECK(length(publication_digest)=64 AND publication_digest NOT GLOB '*[^a-f0-9]*'),
  UNIQUE(telegram_chat_id,telegram_message_id)
);

CREATE TABLE gold_report_supersession_events (
  sequence INTEGER PRIMARY KEY CHECK(sequence>0),
  event_id TEXT NOT NULL UNIQUE,
  event_type TEXT NOT NULL CHECK(event_type='REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION'),
  occurred_at_utc TEXT NOT NULL,
  previous_event_digest TEXT,
  prior_report_id TEXT NOT NULL REFERENCES gold_report_revision_records(report_id) ON DELETE RESTRICT,
  prior_report_digest TEXT NOT NULL CHECK(length(prior_report_digest)=64 AND prior_report_digest NOT GLOB '*[^a-f0-9]*'),
  replacement_report_id TEXT NOT NULL UNIQUE REFERENCES gold_report_revision_records(report_id) ON DELETE RESTRICT,
  replacement_report_digest TEXT NOT NULL CHECK(length(replacement_report_digest)=64 AND replacement_report_digest NOT GLOB '*[^a-f0-9]*'),
  receipt_id TEXT NOT NULL UNIQUE REFERENCES gold_report_publication_receipts(receipt_id) ON DELETE RESTRICT,
  publication_digest TEXT NOT NULL CHECK(length(publication_digest)=64 AND publication_digest NOT GLOB '*[^a-f0-9]*'),
  telegram_message_identity_key TEXT NOT NULL,
  event_digest TEXT NOT NULL CHECK(length(event_digest)=64 AND event_digest NOT GLOB '*[^a-f0-9]*'),
  CHECK ((sequence=1 AND previous_event_digest IS NULL) OR
         (sequence>1 AND length(previous_event_digest)=64))
);

CREATE TRIGGER gold_report_supersession_validate
BEFORE INSERT ON gold_report_supersession_events
BEGIN
  SELECT CASE WHEN NEW.sequence <> COALESCE((SELECT MAX(sequence)+1 FROM gold_report_supersession_events),1)
    THEN RAISE(ABORT,'gold_report_event_sequence_conflict') END;
  SELECT CASE WHEN NEW.previous_event_digest IS NOT
    (SELECT event_digest FROM gold_report_supersession_events ORDER BY sequence DESC LIMIT 1)
    THEN RAISE(ABORT,'gold_report_event_head_conflict') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM gold_report_publication_receipts r
    WHERE r.receipt_id=NEW.receipt_id
      AND r.candidate_id=NEW.replacement_report_id
      AND r.candidate_content_digest=NEW.replacement_report_digest
      AND r.publication_digest=NEW.publication_digest
      AND (CAST(r.telegram_chat_id AS TEXT) || ':' || CAST(r.telegram_message_id AS TEXT))=NEW.telegram_message_identity_key
  ) THEN RAISE(ABORT,'gold_report_publication_receipt_mismatch') END;
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM gold_report_revision_records p
    JOIN gold_report_revision_records n ON n.report_id=NEW.replacement_report_id
    WHERE p.report_id=NEW.prior_report_id
      AND p.report_digest=NEW.prior_report_digest
      AND p.publication_status='CURRENT_AT_PUBLICATION'
      AND p.review_status='UNDER_REVIEW'
      AND n.report_digest=NEW.replacement_report_digest
      AND n.publication_status='UNPUBLISHED_CANDIDATE'
      AND n.prior_report_id=p.report_id
      AND n.prior_report_digest=p.report_digest
  ) THEN RAISE(ABORT,'gold_report_revision_lineage_or_state_mismatch') END;
END;

CREATE TRIGGER gold_report_supersession_apply
AFTER INSERT ON gold_report_supersession_events
BEGIN
  UPDATE gold_report_revision_records
    SET publication_status='SUPERSEDED'
    WHERE report_id=NEW.prior_report_id
      AND publication_status='CURRENT_AT_PUBLICATION'
      AND review_status='UNDER_REVIEW';
  UPDATE gold_report_revision_records
    SET publication_status='CURRENT_AT_PUBLICATION', review_status='CLEAR'
    WHERE report_id=NEW.replacement_report_id
      AND publication_status='UNPUBLISHED_CANDIDATE';
END;

CREATE TRIGGER gold_report_revision_no_direct_status_update
BEFORE UPDATE OF publication_status ON gold_report_revision_records
WHEN NOT EXISTS (
  SELECT 1 FROM gold_report_supersession_events e
  WHERE (e.prior_report_id=OLD.report_id AND NEW.publication_status='SUPERSEDED')
     OR (e.replacement_report_id=OLD.report_id AND NEW.publication_status='CURRENT_AT_PUBLICATION')
)
BEGIN SELECT RAISE(ABORT,'gold_report_status_requires_supersession_event'); END;

CREATE TRIGGER gold_report_receipts_no_update
BEFORE UPDATE ON gold_report_publication_receipts
BEGIN SELECT RAISE(ABORT,'gold_report_publication_receipts_immutable'); END;
CREATE TRIGGER gold_report_receipts_no_delete
BEFORE DELETE ON gold_report_publication_receipts
BEGIN SELECT RAISE(ABORT,'gold_report_publication_receipts_immutable'); END;
CREATE TRIGGER gold_report_events_no_update
BEFORE UPDATE ON gold_report_supersession_events
BEGIN SELECT RAISE(ABORT,'gold_report_supersession_events_append_only'); END;
CREATE TRIGGER gold_report_events_no_delete
BEFORE DELETE ON gold_report_supersession_events
BEGIN SELECT RAISE(ABORT,'gold_report_supersession_events_append_only'); END;
