-- Synthetic local-only transaction smoke for migration 0009.
INSERT INTO gold_report_revision_records
  (report_id,report_digest,publication_status,review_status,created_at_utc)
VALUES
  ('smoke-prior','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'CURRENT_AT_PUBLICATION','UNDER_REVIEW','2026-12-08T10:00:00Z');

INSERT INTO gold_report_revision_records
  (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc)
VALUES
  ('smoke-candidate','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'UNPUBLISHED_CANDIDATE','NOT_REVIEWED','smoke-prior',
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','2026-12-08T10:01:00Z');

INSERT INTO gold_report_publication_receipts
  (receipt_id,candidate_id,candidate_content_digest,validation_digest,authorization_id,delivery_id,attempt_id,
   destination_key,rendered_payload_sha256,telegram_chat_id,telegram_message_id,telegram_date,response_body_sha256,
   response_received_at_utc,receipt_binding_digest,storage_record_id,storage_commit_id,storage_evidence_digest,
   stored_at_utc,publication_digest)
VALUES
  ('smoke-receipt','smoke-candidate','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc','smoke-auth','smoke-delivery','smoke-attempt',
   'PUBLIC_EN','dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
   '-1001234567890',701,1796731200,'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
   '2026-12-08T10:02:00Z','ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
   'smoke-storage','smoke-commit','1111111111111111111111111111111111111111111111111111111111111111',
   '2026-12-08T10:02:01Z','2222222222222222222222222222222222222222222222222222222222222222');

INSERT INTO gold_report_supersession_events
  (sequence,event_id,event_type,occurred_at_utc,previous_event_digest,prior_report_id,prior_report_digest,
   replacement_report_id,replacement_report_digest,receipt_id,publication_digest,telegram_message_identity_key,event_digest)
VALUES
  (1,'smoke-event','REPORT_SUPERSEDED_AFTER_CONFIRMED_PUBLICATION','2026-12-08T10:03:00Z',NULL,
   'smoke-prior','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'smoke-candidate','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'smoke-receipt','2222222222222222222222222222222222222222222222222222222222222222',
   '-1001234567890:701','3333333333333333333333333333333333333333333333333333333333333333');

SELECT
  (SELECT publication_status FROM gold_report_revision_records WHERE report_id='smoke-prior') AS prior_status,
  (SELECT publication_status FROM gold_report_revision_records WHERE report_id='smoke-candidate') AS replacement_status,
  (SELECT COUNT(*) FROM gold_report_publication_receipts WHERE receipt_id='smoke-receipt') AS receipt_count,
  (SELECT COUNT(*) FROM gold_report_supersession_events WHERE event_id='smoke-event') AS event_count;
