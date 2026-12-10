INSERT INTO runner_source_record_evidence
  (server_namespace,account_fingerprint,source_identity,framing_mode,byte_start,byte_end,
   raw_record_bytes,raw_record_sha256,event_type,disposition,projection_evidence_id,batch_id,first_seen_at)
VALUES
  ('CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-file-generation-001','JSONL',0,48,X'7b7d0a',
   'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
   'DIFFERENT','QUARANTINED',NULL,
   'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
   '2026-12-10T00:00:04.000Z');
