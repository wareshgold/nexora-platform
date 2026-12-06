-- Synthetic local-D1 runtime smoke test. Never run with --remote.
CREATE TABLE _ci_attempt_ledger_assertions (
  name TEXT PRIMARY KEY,
  ok INTEGER NOT NULL CHECK (ok = 1)
);

INSERT INTO signal_publication_events
  (id,source_system,source_version,source_event_id,payload_json,payload_sha256,created_at)
VALUES
  ('ci-event-attempt-ledger','CI_SYNTHETIC','CI_1','attempt-ledger-smoke',
   '{"fixture":"attempt-ledger"}','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   '2026-12-05T00:00:00.000Z');

INSERT INTO signal_publication_deliveries
  (id,signal_id,destination_key,idempotency_key,status,attempts,created_at,updated_at)
VALUES
  ('ci-delivery-normal','ci-event-attempt-ledger','PUBLIC_FA',
   'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
   'RESERVED',0,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z'),
  ('ci-delivery-late','ci-event-attempt-ledger','VIP_FA',
   'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
   'RESERVED',0,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z');

UPDATE signal_publication_deliveries
SET status='SENDING',attempts=1,lease_token='ci-lease-normal',
    lease_expires_at='2026-12-05T00:02:00.000Z',
    current_attempt_id='ci-attempt-normal',
    current_attempt_started_at='2026-12-05T00:00:01.000Z',
    current_invocation_id='ci-invocation-normal',
    updated_at='2026-12-05T00:00:01.000Z'
WHERE id='ci-delivery-normal';

INSERT INTO _ci_attempt_ledger_assertions(name,ok)
SELECT 'normal_claim_creates_attempt_and_audit',
  CASE WHEN
    (SELECT COUNT(*) FROM signal_publication_attempts WHERE id='ci-attempt-normal' AND outcome='IN_FLIGHT')=1
    AND
    (SELECT COUNT(*) FROM signal_publication_attempt_audit WHERE id='claim:ci-attempt-normal' AND event_type='CLAIMED')=1
  THEN 1 ELSE 0 END;

UPDATE signal_publication_deliveries
SET status='SENT',lease_token=NULL,lease_expires_at=NULL,
    telegram_chat_id='-1009876543210',telegram_message_id='123456',
    response_http_status=200,
    response_sha256='cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
    sent_at='2026-12-05T00:00:02.000Z',updated_at='2026-12-05T00:00:02.000Z'
WHERE id='ci-delivery-normal';

INSERT INTO _ci_attempt_ledger_assertions(name,ok)
SELECT 'normal_success_persists_identity_and_response_evidence',
  CASE WHEN
    (SELECT COUNT(*) FROM signal_publication_attempts
     WHERE id='ci-attempt-normal' AND outcome='ACCEPTED'
       AND telegram_chat_id='-1009876543210' AND telegram_message_id='123456'
       AND response_http_status=200
       AND response_sha256='cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc')=1
    AND
    (SELECT COUNT(*) FROM signal_publication_attempt_audit
     WHERE id='sent:ci-attempt-normal' AND event_type='SEND_ACCEPTED')=1
  THEN 1 ELSE 0 END;

UPDATE signal_publication_deliveries
SET status='SENDING',attempts=1,lease_token='ci-lease-late',
    lease_expires_at='2026-12-05T00:02:00.000Z',
    current_attempt_id='ci-attempt-late',
    current_attempt_started_at='2026-12-05T00:00:03.000Z',
    current_invocation_id='ci-invocation-late',
    updated_at='2026-12-05T00:00:03.000Z'
WHERE id='ci-delivery-late';

UPDATE signal_publication_deliveries
SET status='UNKNOWN',lease_token=NULL,lease_expires_at=NULL,
    last_error_code='transport_ambiguous',updated_at='2026-12-05T00:00:04.000Z'
WHERE id='ci-delivery-late';

INSERT INTO _ci_attempt_ledger_assertions(name,ok)
SELECT 'unknown_transition_is_recorded',
  CASE WHEN
    (SELECT COUNT(*) FROM signal_publication_attempts WHERE id='ci-attempt-late' AND outcome='UNKNOWN')=1
    AND
    (SELECT COUNT(*) FROM signal_publication_attempt_audit WHERE id='unknown:ci-attempt-late' AND event_type='BECAME_UNKNOWN')=1
  THEN 1 ELSE 0 END;

UPDATE signal_publication_deliveries
SET status='SENT',telegram_chat_id='-1009876543211',telegram_message_id='123457',
    response_http_status=200,
    response_sha256='dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
    sent_at='2026-12-05T00:00:05.000Z',updated_at='2026-12-05T00:00:05.000Z'
WHERE id='ci-delivery-late';

INSERT INTO _ci_attempt_ledger_assertions(name,ok)
SELECT 'late_success_reconciles_exact_unknown_attempt',
  CASE WHEN
    (SELECT COUNT(*) FROM signal_publication_attempts
     WHERE id='ci-attempt-late' AND outcome='ACCEPTED'
       AND telegram_chat_id='-1009876543211' AND telegram_message_id='123457'
       AND response_http_status=200
       AND response_sha256='dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd')=1
    AND
    (SELECT COUNT(*) FROM signal_publication_attempt_audit
     WHERE id='late-success:ci-attempt-late' AND event_type='LATE_SUCCESS_RECONCILED')=1
  THEN 1 ELSE 0 END;

DROP TABLE _ci_attempt_ledger_assertions;
