-- Close a mutability gap in the Attempt Ledger.
-- Evidence may change only as part of a valid outcome transition; accepted
-- attempts require complete normalized response evidence and terminal attempts
-- require a completion timestamp.

CREATE TRIGGER signal_publication_attempt_evidence_requires_transition
BEFORE UPDATE OF telegram_chat_id,telegram_message_id,response_http_status,
                 response_sha256,reason_code,completed_at
ON signal_publication_attempts
WHEN NOT (
  (OLD.outcome='IN_FLIGHT' AND NEW.outcome IN
    ('ACCEPTED','DEFINITELY_REJECTED','UNKNOWN','QUARANTINED'))
  OR
  (OLD.outcome='UNKNOWN' AND NEW.outcome IN ('ACCEPTED','QUARANTINED'))
)
BEGIN
  SELECT RAISE(ABORT,'attempt_evidence_requires_outcome_transition');
END;

CREATE TRIGGER signal_publication_attempt_accepted_requires_evidence
BEFORE UPDATE OF outcome ON signal_publication_attempts
WHEN NEW.outcome='ACCEPTED'
 AND (
   NEW.telegram_chat_id IS NULL
   OR NEW.telegram_message_id IS NULL
   OR NEW.response_http_status IS NOT 200
   OR NEW.response_sha256 IS NULL
   OR length(NEW.response_sha256)<>64
   OR NEW.response_sha256 GLOB '*[^a-f0-9]*'
 )
BEGIN
  SELECT RAISE(ABORT,'accepted_attempt_requires_normalized_evidence');
END;

CREATE TRIGGER signal_publication_attempt_terminal_requires_completion
BEFORE UPDATE OF outcome ON signal_publication_attempts
WHEN NEW.outcome<>'IN_FLIGHT' AND NEW.completed_at IS NULL
BEGIN
  SELECT RAISE(ABORT,'terminal_attempt_requires_completed_at');
END;
