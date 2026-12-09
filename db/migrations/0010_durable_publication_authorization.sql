-- Durable human publication authorization binding for NEXORA Outbox deliveries.
-- Research-only additive migration. Never apply to shared/production D1 without separate approval.

CREATE TABLE signal_publication_authorizations (
  id TEXT PRIMARY KEY NOT NULL,
  delivery_id TEXT NOT NULL UNIQUE REFERENCES signal_publication_deliveries(id) ON DELETE RESTRICT,
  signal_id TEXT NOT NULL REFERENCES signal_publication_events(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  source_system TEXT NOT NULL,
  source_version TEXT NOT NULL,
  source_event_id TEXT NOT NULL,
  destination_key TEXT NOT NULL CHECK (destination_key IN ('PUBLIC_FA','VIP_FA','PUBLIC_EN','VIP_EN')),
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^a-f0-9]*'),
  authorized_by_principal_id TEXT NOT NULL CHECK (length(trim(authorized_by_principal_id)) BETWEEN 1 AND 200),
  approval_evidence_sha256 TEXT NOT NULL CHECK (length(approval_evidence_sha256)=64 AND approval_evidence_sha256 NOT GLOB '*[^a-f0-9]*'),
  authorized_at_utc TEXT NOT NULL,
  expires_at_utc TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','REVOKED')),
  revoked_by_principal_id TEXT,
  revoked_at_utc TEXT,
  revocation_reason TEXT,
  created_at_utc TEXT NOT NULL,
  CHECK (
    (state='ACTIVE' AND revoked_by_principal_id IS NULL AND revoked_at_utc IS NULL AND revocation_reason IS NULL)
    OR
    (state='REVOKED' AND revoked_by_principal_id IS NOT NULL AND revoked_at_utc IS NOT NULL AND revocation_reason IS NOT NULL)
  )
);

CREATE INDEX signal_publication_authorizations_state_expiry
  ON signal_publication_authorizations(state, expires_at_utc);

CREATE TABLE signal_publication_authorization_reservations (
  authorization_id TEXT PRIMARY KEY NOT NULL REFERENCES signal_publication_authorizations(id) ON DELETE RESTRICT,
  delivery_id TEXT NOT NULL UNIQUE REFERENCES signal_publication_deliveries(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  reserved_by_principal_id TEXT NOT NULL,
  reserved_at_utc TEXT NOT NULL
);

CREATE TABLE signal_publication_authorization_audit (
  id TEXT PRIMARY KEY NOT NULL,
  authorization_id TEXT NOT NULL REFERENCES signal_publication_authorizations(id) ON DELETE RESTRICT,
  delivery_id TEXT NOT NULL REFERENCES signal_publication_deliveries(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('AUTHORIZED','RESERVED_FOR_DELIVERY','REVOKED')),
  actor_principal_id TEXT NOT NULL,
  evidence_sha256 TEXT,
  created_at_utc TEXT NOT NULL
);

CREATE TRIGGER signal_publication_authorization_validate_binding
BEFORE INSERT ON signal_publication_authorizations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1
      FROM signal_publication_deliveries d
      JOIN signal_publication_events e ON e.id=d.signal_id
     WHERE d.id=NEW.delivery_id
       AND d.signal_id=NEW.signal_id
       AND d.idempotency_key=NEW.idempotency_key
       AND d.destination_key=NEW.destination_key
       AND e.source_system=NEW.source_system
       AND e.source_version=NEW.source_version
       AND e.source_event_id=NEW.source_event_id
       AND e.payload_sha256=NEW.payload_sha256
  ) THEN RAISE(ABORT,'publication_authorization_delivery_binding_mismatch') END;
  SELECT CASE WHEN NEW.expires_at_utc <= NEW.authorized_at_utc
    THEN RAISE(ABORT,'publication_authorization_expiry_invalid') END;
END;

CREATE TRIGGER signal_publication_authorization_after_insert
AFTER INSERT ON signal_publication_authorizations
BEGIN
  INSERT INTO signal_publication_authorization_audit
    (id,authorization_id,delivery_id,event_type,actor_principal_id,evidence_sha256,created_at_utc)
  VALUES
    ('authorized:' || NEW.id,NEW.id,NEW.delivery_id,'AUTHORIZED',
     NEW.authorized_by_principal_id,NEW.approval_evidence_sha256,NEW.created_at_utc);
END;

CREATE TRIGGER signal_publication_authorization_update_guard
BEFORE UPDATE ON signal_publication_authorizations
WHEN NOT (
  OLD.state='ACTIVE' AND NEW.state='REVOKED'
  AND NEW.id=OLD.id
  AND NEW.delivery_id=OLD.delivery_id
  AND NEW.signal_id=OLD.signal_id
  AND NEW.idempotency_key=OLD.idempotency_key
  AND NEW.source_system=OLD.source_system
  AND NEW.source_version=OLD.source_version
  AND NEW.source_event_id=OLD.source_event_id
  AND NEW.destination_key=OLD.destination_key
  AND NEW.payload_sha256=OLD.payload_sha256
  AND NEW.authorized_by_principal_id=OLD.authorized_by_principal_id
  AND NEW.approval_evidence_sha256=OLD.approval_evidence_sha256
  AND NEW.authorized_at_utc=OLD.authorized_at_utc
  AND NEW.expires_at_utc=OLD.expires_at_utc
  AND NEW.created_at_utc=OLD.created_at_utc
  AND NEW.revoked_by_principal_id IS NOT NULL
  AND NEW.revoked_at_utc IS NOT NULL
  AND NEW.revocation_reason IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_immutable');
END;

CREATE TRIGGER signal_publication_authorization_after_revoke
AFTER UPDATE OF state ON signal_publication_authorizations
WHEN NEW.state='REVOKED' AND OLD.state='ACTIVE'
BEGIN
  INSERT INTO signal_publication_authorization_audit
    (id,authorization_id,delivery_id,event_type,actor_principal_id,evidence_sha256,created_at_utc)
  VALUES
    ('revoked:' || NEW.id,NEW.id,NEW.delivery_id,'REVOKED',
     NEW.revoked_by_principal_id,NEW.approval_evidence_sha256,NEW.revoked_at_utc);
END;

CREATE TRIGGER signal_publication_authorization_no_delete
BEFORE DELETE ON signal_publication_authorizations
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_append_only');
END;

CREATE TRIGGER signal_publication_authorization_reservation_validate
BEFORE INSERT ON signal_publication_authorization_reservations
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM signal_publication_authorizations a
    WHERE a.id=NEW.authorization_id
      AND a.delivery_id=NEW.delivery_id
      AND a.idempotency_key=NEW.idempotency_key
      AND a.state='ACTIVE'
      AND a.expires_at_utc>NEW.reserved_at_utc
  ) THEN RAISE(ABORT,'publication_authorization_not_active_or_binding_mismatch') END;
END;

CREATE TRIGGER signal_publication_authorization_reservation_after_insert
AFTER INSERT ON signal_publication_authorization_reservations
BEGIN
  INSERT INTO signal_publication_authorization_audit
    (id,authorization_id,delivery_id,event_type,actor_principal_id,evidence_sha256,created_at_utc)
  SELECT 'reserved:' || NEW.authorization_id,NEW.authorization_id,NEW.delivery_id,
         'RESERVED_FOR_DELIVERY',NEW.reserved_by_principal_id,
         a.approval_evidence_sha256,NEW.reserved_at_utc
    FROM signal_publication_authorizations a
   WHERE a.id=NEW.authorization_id;
END;

CREATE TRIGGER signal_publication_authorization_reservations_no_update
BEFORE UPDATE ON signal_publication_authorization_reservations
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_reservation_immutable');
END;

CREATE TRIGGER signal_publication_authorization_reservations_no_delete
BEFORE DELETE ON signal_publication_authorization_reservations
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_reservation_append_only');
END;

CREATE TRIGGER signal_publication_authorization_audit_no_update
BEFORE UPDATE ON signal_publication_authorization_audit
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_audit_append_only');
END;

CREATE TRIGGER signal_publication_authorization_audit_no_delete
BEFORE DELETE ON signal_publication_authorization_audit
BEGIN
  SELECT RAISE(ABORT,'publication_authorization_audit_append_only');
END;
