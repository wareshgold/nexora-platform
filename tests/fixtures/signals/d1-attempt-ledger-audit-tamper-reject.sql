UPDATE signal_publication_attempt_audit
SET actor_id='tampered'
WHERE id='claim:ci-attempt-normal';
