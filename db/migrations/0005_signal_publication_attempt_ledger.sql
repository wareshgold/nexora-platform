-- NEXORA Attempt Ledger: isolated additive migration proposal.
-- Do not apply to any shared/production D1 database without separate approval.

ALTER TABLE signal_publication_deliveries
  ADD COLUMN current_attempt_id TEXT;
ALTER TABLE signal_publication_deliveries
  ADD COLUMN current_attempt_started_at TEXT;
ALTER TABLE signal_publication_deliveries
  ADD COLUMN current_invocation_id TEXT;
ALTER TABLE signal_publication_deliveries
  ADD COLUMN telegram_chat_id TEXT;
ALTER TABLE signal_publication_deliveries
  ADD COLUMN response_http_status INTEGER;
ALTER TABLE signal_publication_deliveries
  ADD COLUMN response_sha256 TEXT;

CREATE TABLE signal_publication_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_id TEXT NOT NULL REFERENCES signal_publication_deliveries(id) ON DELETE RESTRICT,
  signal_id TEXT NOT NULL REFERENCES signal_publication_events(id) ON DELETE RESTRICT,
  destination_key TEXT NOT NULL CHECK (destination_key IN ('PUBLIC_FA','VIP_FA','PUBLIC_EN','VIP_EN')),
  idempotency_key TEXT NOT NULL,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  invocation_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  outcome TEXT NOT NULL DEFAULT 'IN_FLIGHT' CHECK (outcome IN ('IN_FLIGHT','ACCEPTED','DEFINITELY_REJECTED','UNKNOWN','QUARANTINED')),
  telegram_chat_id TEXT,
  telegram_message_id TEXT,
  response_http_status INTEGER CHECK (response_http_status IS NULL OR response_http_status BETWEEN 100 AND 599),
  response_sha256 TEXT CHECK (response_sha256 IS NULL OR (length(response_sha256)=64 AND response_sha256 NOT GLOB '*[^a-f0-9]*')),
  reason_code TEXT,
  completed_at TEXT,
  UNIQUE(delivery_id, attempt_number),
  UNIQUE(id, delivery_id),
  CHECK (telegram_chat_id IS NULL OR telegram_message_id IS NOT NULL)
);

CREATE UNIQUE INDEX signal_publication_attempts_telegram_identity
  ON signal_publication_attempts(telegram_chat_id, telegram_message_id)
  WHERE telegram_chat_id IS NOT NULL AND telegram_message_id IS NOT NULL;

CREATE INDEX signal_publication_attempts_delivery
  ON signal_publication_attempts(delivery_id, attempt_number);

CREATE TABLE signal_publication_attempt_audit (
  id TEXT PRIMARY KEY NOT NULL,
  attempt_id TEXT NOT NULL REFERENCES signal_publication_attempts(id) ON DELETE RESTRICT,
  delivery_id TEXT NOT NULL REFERENCES signal_publication_deliveries(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('CLAIMED','SEND_ACCEPTED','DEFINITELY_REJECTED','BECAME_UNKNOWN','LATE_SUCCESS_RECONCILED','QUARANTINED')),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('WORKER_INVOCATION','SYSTEM')),
  actor_id TEXT NOT NULL,
  evidence_sha256 TEXT,
  created_at TEXT NOT NULL
);

-- A successful guarded delivery UPDATE is the sole source of attempt creation.
-- If this INSERT fails, SQLite/D1 rolls back the delivery UPDATE as part of the
-- same statement transaction.
CREATE TRIGGER signal_publication_attempt_validate_late_success
BEFORE UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='SENT' AND OLD.status='UNKNOWN'
BEGIN
  SELECT CASE WHEN NEW.telegram_chat_id IS NULL
    OR NEW.telegram_message_id IS NULL
    OR NEW.response_http_status IS NOT 200
    OR NEW.response_sha256 IS NULL
    OR length(NEW.response_sha256)<>64
    OR NEW.response_sha256 GLOB '*[^a-f0-9]*'
    OR NEW.current_attempt_id IS NULL
    OR NEW.current_invocation_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM signal_publication_attempts a
      WHERE a.id=NEW.current_attempt_id AND a.delivery_id=NEW.id
        AND a.invocation_id=NEW.current_invocation_id
        AND a.outcome='UNKNOWN'
    )
  THEN RAISE(ABORT,'late_success_evidence_or_attempt_mismatch') END;
END;

CREATE TRIGGER signal_publication_attempt_validate_normal_success
BEFORE UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='SENT' AND OLD.status='SENDING'
BEGIN
  SELECT CASE WHEN NEW.telegram_chat_id IS NULL
    OR NEW.telegram_message_id IS NULL
    OR NEW.response_http_status IS NOT 200
    OR NEW.response_sha256 IS NULL
    OR length(NEW.response_sha256)<>64
    OR NEW.response_sha256 GLOB '*[^a-f0-9]*'
    OR NEW.current_attempt_id IS NULL
    OR NOT EXISTS (
      SELECT 1 FROM signal_publication_attempts a
      WHERE a.id=NEW.current_attempt_id AND a.delivery_id=NEW.id
        AND a.invocation_id=NEW.current_invocation_id
        AND a.outcome='IN_FLIGHT'
    )
  THEN RAISE(ABORT,'send_success_attempt_or_chat_identity_mismatch') END;
END;

CREATE TRIGGER signal_publication_attempt_after_claim
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='SENDING' AND OLD.status<>'SENDING'
BEGIN
  INSERT INTO signal_publication_attempts
    (id,delivery_id,signal_id,destination_key,idempotency_key,attempt_number,
     payload_sha256,invocation_id,started_at,outcome)
  SELECT NEW.current_attempt_id,NEW.id,NEW.signal_id,NEW.destination_key,
         NEW.idempotency_key,NEW.attempts,e.payload_sha256,
         NEW.current_invocation_id,NEW.current_attempt_started_at,'IN_FLIGHT'
  FROM signal_publication_events e
  WHERE e.id=NEW.signal_id
    AND NEW.current_attempt_id IS NOT NULL
    AND NEW.current_invocation_id IS NOT NULL
    AND NEW.current_attempt_started_at IS NOT NULL;
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,created_at)
  VALUES
    ('claim:' || NEW.current_attempt_id,NEW.current_attempt_id,NEW.id,
     'CLAIMED','WORKER_INVOCATION',NEW.current_invocation_id,NEW.current_attempt_started_at);
END;

CREATE TRIGGER signal_publication_attempt_on_unknown
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='UNKNOWN' AND OLD.status='SENDING'
BEGIN
  UPDATE signal_publication_attempts
  SET outcome='UNKNOWN',reason_code=NEW.last_error_code,completed_at=NEW.updated_at
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id AND outcome='IN_FLIGHT';
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,created_at)
  SELECT 'unknown:' || id,id,delivery_id,'BECAME_UNKNOWN','SYSTEM','lease_or_transport',NEW.updated_at
  FROM signal_publication_attempts
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id;
END;

CREATE TRIGGER signal_publication_attempt_on_failed
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status IN ('FAILED_RETRYABLE','FAILED_TERMINAL') AND OLD.status='SENDING'
BEGIN
  UPDATE signal_publication_attempts
  SET outcome='DEFINITELY_REJECTED',reason_code=NEW.last_error_code,completed_at=NEW.updated_at
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id AND outcome='IN_FLIGHT';
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,created_at)
  SELECT 'rejected:' || id,id,delivery_id,'DEFINITELY_REJECTED','SYSTEM','classified_response',NEW.updated_at
  FROM signal_publication_attempts
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id;
END;

-- Late success is accepted only through an exact, guarded UNKNOWN -> SENT UPDATE.
-- The trigger persists normalized evidence and audit in the same statement.
CREATE TRIGGER signal_publication_attempt_on_late_success
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='SENT' AND OLD.status='UNKNOWN'
BEGIN
  UPDATE signal_publication_attempts
  SET outcome='ACCEPTED',telegram_chat_id=NEW.telegram_chat_id,
      telegram_message_id=NEW.telegram_message_id,
      response_http_status=NEW.response_http_status,
      response_sha256=NEW.response_sha256,reason_code='late_success_same_invocation',
      completed_at=NEW.sent_at
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id
    AND outcome='UNKNOWN';
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,evidence_sha256,created_at)
  VALUES
    ('late-success:' || NEW.current_attempt_id,NEW.current_attempt_id,NEW.id,
     'LATE_SUCCESS_RECONCILED','WORKER_INVOCATION',NEW.current_invocation_id,
     NEW.response_sha256,NEW.sent_at);
END;


CREATE TRIGGER signal_publication_attempt_on_normal_success
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='SENT' AND OLD.status='SENDING'
BEGIN
  UPDATE signal_publication_attempts
  SET outcome='ACCEPTED',telegram_chat_id=NEW.telegram_chat_id,
      telegram_message_id=NEW.telegram_message_id,
      response_http_status=NEW.response_http_status,
      response_sha256=NEW.response_sha256,
      completed_at=NEW.sent_at
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id AND outcome='IN_FLIGHT';
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,created_at)
  SELECT 'sent:' || id,id,delivery_id,'SEND_ACCEPTED',
         'WORKER_INVOCATION',invocation_id,NEW.sent_at
  FROM signal_publication_attempts
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id;
END;


CREATE TRIGGER signal_publication_attempt_on_quarantine
AFTER UPDATE OF status ON signal_publication_deliveries
WHEN NEW.status='QUARANTINED' AND OLD.status<>'QUARANTINED'
BEGIN
  UPDATE signal_publication_attempts
  SET outcome='QUARANTINED',reason_code=NEW.last_error_code,completed_at=NEW.updated_at
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id
    AND outcome IN ('IN_FLIGHT','UNKNOWN');
  INSERT INTO signal_publication_attempt_audit
    (id,attempt_id,delivery_id,event_type,actor_type,actor_id,created_at)
  SELECT 'quarantined:' || id,id,delivery_id,'QUARANTINED','SYSTEM',
         'quarantine_transition',NEW.updated_at
  FROM signal_publication_attempts
  WHERE id=NEW.current_attempt_id AND delivery_id=NEW.id;
END;


CREATE TRIGGER signal_publication_attempt_audit_no_update
BEFORE UPDATE ON signal_publication_attempt_audit
BEGIN
  SELECT RAISE(ABORT,'attempt_audit_append_only');
END;

CREATE TRIGGER signal_publication_attempt_audit_no_delete
BEFORE DELETE ON signal_publication_attempt_audit
BEGIN
  SELECT RAISE(ABORT,'attempt_audit_append_only');
END;

CREATE TRIGGER signal_publication_attempt_outcome_transition
BEFORE UPDATE OF outcome ON signal_publication_attempts
WHEN NOT (
  (OLD.outcome='IN_FLIGHT' AND NEW.outcome IN ('ACCEPTED','DEFINITELY_REJECTED','UNKNOWN','QUARANTINED'))
  OR (OLD.outcome='UNKNOWN' AND NEW.outcome IN ('ACCEPTED','QUARANTINED'))
)
BEGIN
  SELECT RAISE(ABORT,'invalid_attempt_outcome_transition');
END;

CREATE TRIGGER signal_publication_attempts_no_update_identity
BEFORE UPDATE OF id,delivery_id,signal_id,destination_key,idempotency_key,
                 attempt_number,payload_sha256,invocation_id,started_at
ON signal_publication_attempts
BEGIN
  SELECT RAISE(ABORT,'attempt_identity_immutable');
END;

CREATE TRIGGER signal_publication_attempts_no_delete
BEFORE DELETE ON signal_publication_attempts
BEGIN
  SELECT RAISE(ABORT,'attempt_ledger_append_only');
END;
