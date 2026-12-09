function requiredString(value, field, max = 200) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function validUtc(value, field) {
  requiredString(value, field, 40);
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function validSha256(value, field) {
  requiredString(value, field, 64);
  if (!/^[a-f0-9]{64}$/.test(value)) throw new TypeError(`invalid_${field}`);
  return value;
}

/**
 * Durable, delivery-scoped publication authorization storage.
 *
 * This repository does not decide whether a human approval is legitimate.
 * Its caller must authenticate the human action and supply the immutable
 * approval evidence digest. It binds that approval to exactly one existing
 * Outbox delivery and records an append-only reservation before send.
 */
export class D1PublicationAuthorizationRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function") {
      throw new TypeError("D1 database binding with prepare required");
    }
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.newId = options.newId ?? (() => crypto.randomUUID());
  }

  timestamp() {
    return validUtc(this.now(), "clock");
  }

  async createAuthorization(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("invalid_publication_authorization");
    }
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 100);
    if (!/^nexora-delivery-v1:[a-f0-9]{64}$/.test(idempotencyKey)) {
      throw new TypeError("invalid_idempotency_key");
    }
    const deliveryId = requiredString(input.deliveryId, "delivery_id", 200);
    const destinationKey = requiredString(input.destinationKey, "destination_key", 20);
    const sourceSystem = requiredString(input.sourceSystem, "source_system", 80);
    const sourceVersion = requiredString(input.sourceVersion, "source_version", 120);
    const sourceEventId = requiredString(input.sourceEventId, "source_event_id", 200);
    const payloadSha256 = validSha256(input.payloadSha256, "payload_sha256");
    const authorizedBy = requiredString(input.authorizedByPrincipalId, "authorized_by_principal_id", 200);
    const approvalEvidenceSha256 = validSha256(input.approvalEvidenceSha256, "approval_evidence_sha256");
    const approvalEvidenceJson = requiredString(input.approvalEvidenceJson, "approval_evidence_json", 16_384);
    let approvalEvidence;
    try { approvalEvidence = JSON.parse(approvalEvidenceJson); } catch { throw new TypeError("invalid_approval_evidence_json"); }
    if (!approvalEvidence || typeof approvalEvidence !== "object" || Array.isArray(approvalEvidence) ||
        JSON.stringify(approvalEvidence) !== approvalEvidenceJson ||
        await sha256Hex(approvalEvidenceJson) !== approvalEvidenceSha256) {
      throw new TypeError("approval_evidence_digest_or_canonical_json_mismatch");
    }
    const expectedDeliveryStatus = input.expectedDeliveryStatus === undefined
      ? null
      : requiredString(input.expectedDeliveryStatus, "expected_delivery_status", 32);
    if (expectedDeliveryStatus !== null && !["RESERVED", "FAILED_RETRYABLE"].includes(expectedDeliveryStatus)) {
      throw new TypeError("invalid_expected_delivery_status");
    }
    const authorizedAt = input.authorizedAtUtc === undefined
      ? this.timestamp()
      : validUtc(input.authorizedAtUtc, "authorized_at_utc");
    const expiresAt = validUtc(input.expiresAtUtc, "expires_at_utc");
    if (Date.parse(expiresAt) <= Date.parse(authorizedAt)) {
      throw new TypeError("publication_authorization_expiry_must_be_future");
    }

    const result = await this.db.prepare(
      `INSERT INTO signal_publication_authorizations
        (id,delivery_id,signal_id,idempotency_key,source_system,source_version,source_event_id,
         destination_key,payload_sha256,authorized_by_principal_id,approval_evidence_sha256,approval_evidence_json,
         authorized_at_utc,expires_at_utc,state,created_at_utc)
       SELECT ?,d.id,e.id,d.idempotency_key,e.source_system,e.source_version,e.source_event_id,
              d.destination_key,e.payload_sha256,?,?,?,?,?,'ACTIVE',?
         FROM signal_publication_deliveries d
         JOIN signal_publication_events e ON e.id=d.signal_id
        WHERE d.id=? AND d.idempotency_key=? AND d.destination_key=?
          AND e.source_system=? AND e.source_version=? AND e.source_event_id=?
          AND e.payload_sha256=?
          AND ((? IS NULL AND d.status IN ('RESERVED','FAILED_RETRYABLE')) OR d.status=?)
       RETURNING id`,
    ).bind(
      this.newId(), authorizedBy, approvalEvidenceSha256, approvalEvidenceJson, authorizedAt, expiresAt, authorizedAt,
      deliveryId, idempotencyKey, destinationKey, sourceSystem, sourceVersion, sourceEventId, payloadSha256,
      expectedDeliveryStatus, expectedDeliveryStatus,
    ).first();

    if (!result) throw new Error("publication_authorization_delivery_mismatch_or_not_eligible");
    return Object.freeze({ authorizationId: result.id, state: "ACTIVE", authorizedAtUtc: authorizedAt, expiresAtUtc: expiresAt });
  }

  async reserveForDelivery(context, reservedByPrincipalId) {
    if (!context || typeof context !== "object" || Array.isArray(context)) return false;
    const deliveryId = requiredString(context.deliveryId, "delivery_id", 200);
    const idempotencyKey = requiredString(context.idempotencyKey, "idempotency_key", 100);
    const destinationKey = requiredString(context.destinationKey, "destination_key", 20);
    const sourceSystem = requiredString(context.sourceSystem, "source_system", 80);
    const sourceVersion = requiredString(context.sourceVersion, "source_version", 120);
    const sourceEventId = requiredString(context.sourceEventId, "source_event_id", 200);
    const payloadSha256 = validSha256(context.payloadSha256, "payload_sha256");
    const actor = requiredString(reservedByPrincipalId, "reserved_by_principal_id", 200);
    const now = this.timestamp();

    const authorization = await this.db.prepare(
      `SELECT a.id,a.delivery_id,a.idempotency_key,a.destination_key,
              a.source_system,a.source_version,a.source_event_id,a.payload_sha256,
              a.state,a.expires_at_utc
         FROM signal_publication_authorizations a
        WHERE a.delivery_id=? AND a.idempotency_key=? AND a.destination_key=?
          AND a.source_system=? AND a.source_version=? AND a.source_event_id=?
          AND a.payload_sha256=?`,
    ).bind(deliveryId, idempotencyKey, destinationKey, sourceSystem, sourceVersion, sourceEventId, payloadSha256).first();

    if (!authorization || authorization.state !== "ACTIVE") return false;

    const existing = await this.db.prepare(
      `SELECT authorization_id,delivery_id,idempotency_key
         FROM signal_publication_authorization_reservations
        WHERE delivery_id=?`,
    ).bind(deliveryId).first();

    if (existing) {
      return existing.authorization_id === authorization.id &&
        existing.delivery_id === deliveryId &&
        existing.idempotency_key === idempotencyKey;
    }

    if (Date.parse(authorization.expires_at_utc) <= Date.parse(now)) return false;

    await this.db.prepare(
      `INSERT OR IGNORE INTO signal_publication_authorization_reservations
        (authorization_id,delivery_id,idempotency_key,reserved_by_principal_id,reserved_at_utc)
       SELECT id,delivery_id,idempotency_key,?,?
         FROM signal_publication_authorizations
        WHERE id=? AND state='ACTIVE' AND expires_at_utc>?
          AND delivery_id=? AND idempotency_key=?`,
    ).bind(actor, now, authorization.id, now, deliveryId, idempotencyKey).run();

    const reservation = await this.db.prepare(
      `SELECT authorization_id,delivery_id,idempotency_key
         FROM signal_publication_authorization_reservations
        WHERE delivery_id=?`,
    ).bind(deliveryId).first();

    return Boolean(reservation &&
      reservation.authorization_id === authorization.id &&
      reservation.delivery_id === deliveryId &&
      reservation.idempotency_key === idempotencyKey);
  }

  async revokeAuthorization(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("invalid_publication_authorization_revocation");
    }
    const authorizationId = requiredString(input.authorizationId, "authorization_id", 200);
    const revokedBy = requiredString(input.revokedByPrincipalId, "revoked_by_principal_id", 200);
    const reason = requiredString(input.reason, "revocation_reason", 240);
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_authorizations
          SET state='REVOKED',revoked_by_principal_id=?,revoked_at_utc=?,revocation_reason=?
        WHERE id=? AND state='ACTIVE'
        RETURNING id`,
    ).bind(revokedBy, now, reason, authorizationId).first();
    return Boolean(result);
  }
}

/** Bind an existing approval to one delivery before the adapter claims its Outbox attempt. */
export function createD1PublicationAuthorizationGuard({ db, reservedByPrincipalId, now, newId }) {
  const repository = new D1PublicationAuthorizationRepository(db, { now, newId });
  return (deliveryContext) => repository.reserveForDelivery(deliveryContext, reservedByPrincipalId);
}
