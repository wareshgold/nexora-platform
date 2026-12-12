-- Satisfy the later projection-staging guard so this fixture specifically
-- proves the earlier complete-source-receipt reconciliation trigger.
INSERT INTO runner_ingest_projection_batch_staging
  (batch_id,byte_start,event_sha256,projection_inserted)
VALUES
  ('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
   0,'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',1);

INSERT INTO runner_ingest_batch_receipts
  (batch_id,payload_sha256,server_namespace,account_fingerprint,source_identity,framing_mode,
   byte_start,byte_end,source_received,source_accepted,source_quarantined,
   source_records_inserted,source_records_duplicated,projections_inserted,projections_duplicated,
   quarantines_inserted,quarantines_duplicated,conflicts,committed_at)
VALUES
  ('ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
   'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
   'CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-empty-generation','JSONL',0,10,1,1,0,1,0,1,0,0,0,0,
   '2026-12-10T00:00:05.000Z');
