-- Persist the full immutable operator-approval evidence, not only its digest.
-- Isolated research migration; never apply to shared/production D1 without separate approval.

ALTER TABLE signal_publication_authorizations
  ADD COLUMN approval_evidence_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(approval_evidence_json));

CREATE TRIGGER signal_publication_authorization_evidence_immutable
BEFORE UPDATE OF approval_evidence_json ON signal_publication_authorizations
WHEN NEW.approval_evidence_json <> OLD.approval_evidence_json
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_evidence_immutable');
END;
