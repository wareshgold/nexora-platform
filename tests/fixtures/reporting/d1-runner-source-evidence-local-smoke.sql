-- Synthetic-only local D1 smoke test for source bytes, quarantine, and complete receipts.
INSERT INTO runner_lifecycle_event_evidence
  (server_namespace,account_fingerprint,symbol_name,event_type,event_sha256,raw_event_json,first_seen_at)
VALUES
  ('CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'XAUUSD.ecn','TRAIL_UPDATE',
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   '{"event":"TRAIL_UPDATE","symbol":"XAUUSD.ecn"}','2026-12-10T00:00:00.000Z');

INSERT INTO runner_source_record_evidence
  (server_namespace,account_fingerprint,source_identity,framing_mode,byte_start,byte_end,
   raw_record_bytes,raw_record_sha256,event_type,disposition,projection_evidence_id,batch_id,first_seen_at)
VALUES
  ('CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-file-generation-001','JSONL',0,48,
   X'7b226576656e74223a22545241494c5f555044415445222c2273796d626f6c223a225841555553442e65636e227d0d0a',
   'a30b00d2d186583b5d12b059e9dfed98f9823d96aed494eb4b39655e1f2e1fe4',
   'TRAIL_UPDATE','ACCEPTED_PROJECTION',
   (SELECT id FROM runner_lifecycle_event_evidence WHERE event_sha256='aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'),
   'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   '2026-12-10T00:00:00.000Z');

INSERT INTO runner_source_record_evidence
  (server_namespace,account_fingerprint,source_identity,framing_mode,byte_start,byte_end,
   raw_record_bytes,raw_record_sha256,event_type,disposition,projection_evidence_id,batch_id,first_seen_at)
VALUES
  ('CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-file-generation-001','JSONL',48,92,
   X'7b226576656e74223a2243414e444944415445222c2273796d626f6c223a225841555553442e65636e227d0a',
   '7d844dc079a91daf38d08f10d9ace0c706a61011aed4beb42ba27376b66c99ab',
   'CANDIDATE','QUARANTINED',NULL,
   'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   '2026-12-10T00:00:00.000Z');

INSERT INTO runner_source_record_quarantine
  (source_record_id,reason_code,reason_detail_json,quarantined_at)
VALUES
  ((SELECT id FROM runner_source_record_evidence WHERE byte_start=48 AND byte_end=92),
   'UNSUPPORTED_EVENT_TYPE','{"event":"CANDIDATE"}','2026-12-10T00:00:01.000Z');

INSERT INTO runner_ingest_projection_batch_staging
  (batch_id,byte_start,event_sha256,projection_inserted)
VALUES
  ('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',0,
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',1);

INSERT INTO runner_ingest_batch_receipts
  (batch_id,payload_sha256,server_namespace,account_fingerprint,source_identity,framing_mode,
   byte_start,byte_end,source_received,source_accepted,source_quarantined,
   source_records_inserted,source_records_duplicated,projections_inserted,projections_duplicated,
   quarantines_inserted,quarantines_duplicated,conflicts,committed_at)
VALUES
  ('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
   'CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-file-generation-001','JSONL',0,92,2,1,1,2,0,1,0,1,0,0,
   '2026-12-10T00:00:02.000Z');

DELETE FROM runner_ingest_projection_batch_staging
WHERE batch_id='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

-- A same source identity/range with different bytes is retained as conflict evidence.
INSERT INTO runner_source_record_conflicts
  (server_namespace,account_fingerprint,source_identity,byte_start,byte_end,
   existing_sha256,incoming_sha256,incoming_raw_record_bytes,batch_id,reason_code,detected_at)
VALUES
  ('CI-RUNNER-SERVER','sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'synthetic-file-generation-001',0,48,
   'a30b00d2d186583b5d12b059e9dfed98f9823d96aed494eb4b39655e1f2e1fe4',
   'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
   X'7b226576656e74223a22444946464552454e54227d0a',
   'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'SOURCE_RANGE_PAYLOAD_MISMATCH','2026-12-10T00:00:02.500Z');

-- A same-ID/different-digest attempt is retained as conflict evidence, not a second receipt.
INSERT INTO runner_ingest_batch_conflicts
  (batch_id,existing_payload_sha256,incoming_payload_sha256,incoming_source_identity,
   incoming_byte_start,incoming_byte_end,reason_code,detected_at)
VALUES
  ('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
   'dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
   'synthetic-file-generation-001',0,92,'BATCH_ID_PAYLOAD_MISMATCH',
   '2026-12-10T00:00:03.000Z');

CREATE TABLE ci_runner_source_assert (value INTEGER NOT NULL CHECK(value=1));
INSERT INTO ci_runner_source_assert(value)
SELECT CASE WHEN
  (SELECT COUNT(*) FROM runner_source_record_evidence)=2
  AND (SELECT COUNT(*) FROM runner_source_record_quarantine)=1
  AND (SELECT COUNT(*) FROM runner_ingest_batch_receipts WHERE source_received=source_accepted+source_quarantined)=1
  AND (SELECT COUNT(*) FROM runner_ingest_batch_conflicts WHERE reason_code='BATCH_ID_PAYLOAD_MISMATCH')=1
  AND (SELECT COUNT(*) FROM runner_source_record_conflicts WHERE reason_code='SOURCE_RANGE_PAYLOAD_MISMATCH')=1
  AND (SELECT hex(raw_record_bytes) FROM runner_source_record_evidence WHERE byte_start=0)=
      '7B226576656E74223A22545241494C5F555044415445222C2273796D626F6C223A225841555553442E65636E227D0D0A'
  AND (SELECT typeof(raw_record_bytes) FROM runner_source_record_evidence WHERE byte_start=0)='blob'
  AND (SELECT length(raw_record_bytes) FROM runner_source_record_evidence WHERE byte_start=0)=48
THEN 1 ELSE 0 END;
DROP TABLE ci_runner_source_assert;
