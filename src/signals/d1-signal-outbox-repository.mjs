import { createSignalDeliveryIdempotencyKey } from "./delivery-idempotency-key.mjs";

const DESTINATIONS = new Set(["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"]);

function requiredString(value, field, max = 200) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function validIso(value, field) {
  requiredString(value, field, 40);
  if (!Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function sha256Hex(bytes) {
  return crypto.subtle.digest("SHA-256", bytes).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

/**
 * D1-backed signal publication reservation and delivery state repository.
 *
 * This class does not contact Telegram. It only reserves and transitions
 * durable delivery records. Ambiguous sends must transition to UNKNOWN and
 * are never automatically reclaimed for another send.
 */
export class D1SignalOutboxRepository {
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== "function" || typeof db.batch !== "function") {
      throw new TypeError("D1 database binding with prepare/batch required");
    }
    this.db = db;
    this.now = options.now ?? (() => new Date().toISOString());
    this.newId = options.newId ?? (() => crypto.randomUUID());
    this.leaseMs = options.leaseMs ?? 120_000;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.retryDelayMs = options.retryDelayMs ?? 300_000;
    for (const [name, value, min] of [
      ["leaseMs", this.leaseMs, 1_000],
      ["maxAttempts", this.maxAttempts, 1],
      ["retryDelayMs", this.retryDelayMs, 1_000],
    ]) {
      if (!Number.isSafeInteger(value) || value < min) throw new TypeError(`invalid_${name}`);
    }
  }

  timestamp() {
    return validIso(this.now(), "clock");
  }

  async reserveSignal(signal, destinationKeys) {
    if (!signal || typeof signal !== "object" || Array.isArray(signal)) {
      throw new TypeError("invalid_signal");
    }
    const sourceSystem = requiredString(signal.sourceSystem, "source_system", 80);
    const sourceVersion = requiredString(signal.sourceVersion, "source_version", 120);
    const sourceEventId = requiredString(signal.sourceEventId, "source_event_id", 200);
    if (!signal.payload || typeof signal.payload !== "object" || Array.isArray(signal.payload)) {
      throw new TypeError("invalid_signal_payload");
    }
    if (!Array.isArray(destinationKeys) || destinationKeys.length < 1 ||
        destinationKeys.some((key) => !DESTINATIONS.has(key)) ||
        new Set(destinationKeys).size !== destinationKeys.length) {
      throw new TypeError("invalid_destination_keys");
    }

    const payloadJson = JSON.stringify(signal.payload);
    if (typeof payloadJson !== "string" || payloadJson.length > 32_000) {
      throw new TypeError("invalid_signal_payload_size");
    }
    const payloadSha256 = await sha256Hex(new TextEncoder().encode(payloadJson));
    const now = this.timestamp();
    const eventId = this.newId();

    const statements = [
      this.db.prepare(
        `INSERT OR IGNORE INTO signal_publication_events
          (id,source_system,source_version,source_event_id,payload_json,payload_sha256,created_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).bind(eventId, sourceSystem, sourceVersion, sourceEventId, payloadJson, payloadSha256, now),
    ];

    const deliveryKeys = [];
    for (const destinationKey of destinationKeys) {
      const idempotencyKey = await createSignalDeliveryIdempotencyKey({
        sourceSystem,
        sourceVersion,
        sourceEventId,
        destinationId: destinationKey,
      });
      deliveryKeys.push({ destinationKey, idempotencyKey });
      statements.push(
        this.db.prepare(
          `INSERT OR IGNORE INTO signal_publication_deliveries
            (id,signal_id,destination_key,idempotency_key,status,attempts,created_at,updated_at)
           SELECT ?,id,?,?, 'RESERVED',0,?,?
           FROM signal_publication_events
           WHERE source_system=? AND source_version=? AND source_event_id=?
             AND payload_sha256=?`,
        ).bind(
          this.newId(), destinationKey, idempotencyKey, now, now,
          sourceSystem, sourceVersion, sourceEventId, payloadSha256,
        ),
      );
    }

    // D1 batch executes the reservation statements atomically.
    await this.db.batch(statements);

    const event = await this.db.prepare(
      `SELECT id,payload_sha256 FROM signal_publication_events
       WHERE source_system=? AND source_version=? AND source_event_id=?`,
    ).bind(sourceSystem, sourceVersion, sourceEventId).first();

    if (!event) throw new Error("signal_reservation_missing");
    if (event.payload_sha256 !== payloadSha256) {
      throw new Error("signal_payload_immutable_conflict");
    }

    const deliveries = [];
    for (const item of deliveryKeys) {
      const row = await this.db.prepare(
        `SELECT idempotency_key,destination_key,status,attempts,telegram_message_id
         FROM signal_publication_deliveries
         WHERE signal_id=? AND destination_key=?`,
      ).bind(event.id, item.destinationKey).first();
      if (!row || row.idempotency_key !== item.idempotencyKey) {
        throw new Error("signal_delivery_reservation_conflict");
      }
      deliveries.push(row);
    }

    return Object.freeze({
      signalId: event.id,
      payloadSha256,
      deliveries: Object.freeze(deliveries),
    });
  }

  async claimDelivery(idempotencyKey) {
    requiredString(idempotencyKey, "idempotency_key", 100);
    const now = this.timestamp();
    const nowMs = Date.parse(now);
    const token = this.newId();
    const attemptId = this.newId();
    const invocationId = this.newId();
    const expires = new Date(nowMs + this.leaseMs).toISOString();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='SENDING', attempts=attempts+1, lease_token=?, lease_expires_at=?,
           current_attempt_id=?, current_attempt_started_at=?, current_invocation_id=?,
           next_retry_at=NULL, last_error_code=NULL, updated_at=?
       WHERE idempotency_key=? AND attempts < ?
         AND (
           status='RESERVED'
           OR (status='FAILED_RETRYABLE' AND (next_retry_at IS NULL OR next_retry_at <= ?))
         )
       RETURNING id`,
    ).bind(token, expires, attemptId, now, invocationId, now, idempotencyKey, this.maxAttempts, now).first();

    // D1 meta.changes uses sqlite3_total_changes(), which includes trigger writes.
    // RETURNING distinguishes a matched delivery row from a zero-row claim.
    return result
      ? Object.freeze({ leaseToken: token, leaseExpiresAt: expires, attemptId, invocationId })
      : null;
  }

  /**
   * Claim a delivery only while its exact durable publication authorization
   * remains ACTIVE and is reserved for this exact delivery/idempotency key.
   * The authorization check and Outbox state transition are one SQL statement,
   * so revocation committed before this claim prevents the send.
   */
  async claimAuthorizedDelivery(idempotencyKey) {
    requiredString(idempotencyKey, "idempotency_key", 100);
    const now = this.timestamp();
    const nowMs = Date.parse(now);
    const token = this.newId();
    const attemptId = this.newId();
    const invocationId = this.newId();
    const expires = new Date(nowMs + this.leaseMs).toISOString();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='SENDING', attempts=attempts+1, lease_token=?, lease_expires_at=?,
           current_attempt_id=?, current_attempt_started_at=?, current_invocation_id=?,
           next_retry_at=NULL, last_error_code=NULL, updated_at=?
       WHERE idempotency_key=? AND attempts < ?
         AND (
           status='RESERVED'
           OR (status='FAILED_RETRYABLE' AND (next_retry_at IS NULL OR next_retry_at <= ?))
         )
         AND EXISTS (
           SELECT 1
             FROM signal_publication_authorization_reservations r
             JOIN signal_publication_authorizations a ON a.id=r.authorization_id
            WHERE r.delivery_id=signal_publication_deliveries.id
              AND r.idempotency_key=signal_publication_deliveries.idempotency_key
              AND a.delivery_id=signal_publication_deliveries.id
              AND a.idempotency_key=signal_publication_deliveries.idempotency_key
              AND a.state='ACTIVE'
         )
       RETURNING id`,
    ).bind(token, expires, attemptId, now, invocationId, now, idempotencyKey, this.maxAttempts, now).first();

    return result
      ? Object.freeze({ leaseToken: token, leaseExpiresAt: expires, attemptId, invocationId })
      : null;
  }

  async markSent(idempotencyKey, leaseToken, telegramMessageId, telegramChatId, responseHttpStatus, responseSha256) {
    requiredString(leaseToken, "lease_token", 200);
    const messageId = String(telegramMessageId);
    if (!/^[1-9][0-9]*$/.test(messageId)) throw new TypeError("invalid_telegram_message_id");
    const chatId = requiredString(String(telegramChatId ?? ""), "telegram_chat_id", 32);
    if (!/^-?[1-9][0-9]*$/.test(chatId)) throw new TypeError("invalid_telegram_chat_id");
    if (responseHttpStatus !== 200) throw new TypeError("invalid_accepted_http_status");
    requiredString(responseSha256, "response_sha256", 64);
    if (!/^[a-f0-9]{64}$/.test(responseSha256)) throw new TypeError("invalid_response_sha256");
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='SENT', lease_token=NULL, lease_expires_at=NULL,
           telegram_message_id=?, telegram_chat_id=?, response_http_status=?, response_sha256=?,
           sent_at=?, updated_at=?, last_error_code=NULL
       WHERE idempotency_key=? AND status='SENDING' AND lease_token=?
       RETURNING id`,
    ).bind(messageId, chatId, responseHttpStatus, responseSha256, now, now, idempotencyKey, leaseToken).first();
    if (!result) throw new Error("signal_delivery_lease_lost");
  }

  /**
   * Reconcile a late accepted response only while the original invocation
   * still holds the exact immutable attempt context. This method never calls
   * Telegram and stores only normalized response evidence.
   */
  async reconcileLateSuccess(input) {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("invalid_reconciliation");
    }
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 100);
    const attemptId = requiredString(input.attemptId, "attempt_id", 200);
    const invocationId = requiredString(input.invocationId, "invocation_id", 200);
    const chatId = requiredString(String(input.telegramChatId ?? ""), "telegram_chat_id", 32);
    if (!/^-?[1-9][0-9]*$/.test(chatId)) throw new TypeError("invalid_telegram_chat_id");
    const messageId = String(input.telegramMessageId ?? "");
    if (!/^[1-9][0-9]*$/.test(messageId)) throw new TypeError("invalid_telegram_message_id");
    if (input.httpStatus !== 200) throw new TypeError("invalid_accepted_http_status");
    const responseSha256 = requiredString(input.responseSha256, "response_sha256", 64);
    if (!/^[a-f0-9]{64}$/.test(responseSha256)) throw new TypeError("invalid_response_sha256");
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='SENT', telegram_message_id=?, telegram_chat_id=?,
           response_http_status=?, response_sha256=?,
           sent_at=?, updated_at=?, last_error_code=NULL
       WHERE idempotency_key=? AND status='UNKNOWN'
         AND current_attempt_id=? AND current_invocation_id=?
         AND EXISTS (
           SELECT 1 FROM signal_publication_attempts a
           WHERE a.id=current_attempt_id AND a.delivery_id=signal_publication_deliveries.id
             AND a.id=? AND a.invocation_id=? AND a.outcome='UNKNOWN'
             AND a.idempotency_key=signal_publication_deliveries.idempotency_key
         )
       RETURNING id`,
    ).bind(
      messageId, chatId, input.httpStatus, responseSha256, now, now,
      idempotencyKey, attemptId, invocationId, attemptId, invocationId,
    ).first();
    return Boolean(result);
  }

  async markFailed(idempotencyKey, leaseToken, errorCode) {
    requiredString(leaseToken, "lease_token", 200);
    if (!/^[a-z0-9_]{1,64}$/.test(errorCode ?? "")) {
      throw new TypeError("invalid_delivery_failure");
    }
    const now = this.timestamp();
    // Only an explicit, definite Telegram rate-limit rejection is retryable.
    // Timeouts, transport failures, and unclassified outcomes must use UNKNOWN.
    const retryAllowed = errorCode === "telegram_rate_limited";
    const retryAt = retryAllowed
      ? new Date(Date.parse(now) + this.retryDelayMs).toISOString()
      : null;
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status=CASE WHEN ?=1 AND attempts < ? THEN 'FAILED_RETRYABLE' ELSE 'FAILED_TERMINAL' END,
           lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=CASE WHEN ?=1 AND attempts < ? THEN ? ELSE NULL END,
           last_error_code=?, updated_at=?
       WHERE idempotency_key=? AND status='SENDING' AND lease_token=?
       RETURNING id`,
    ).bind(
      retryAllowed ? 1 : 0, this.maxAttempts,
      retryAllowed ? 1 : 0, this.maxAttempts, retryAt,
      errorCode, now, idempotencyKey, leaseToken,
    ).first();
    if (!result) throw new Error("signal_delivery_lease_lost");
  }

  async markUnknown(idempotencyKey, leaseToken, errorCode = "ambiguous_outcome") {
    requiredString(leaseToken, "lease_token", 200);
    if (!/^[a-z0-9_]{1,64}$/.test(errorCode)) throw new TypeError("invalid_error_code");
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=NULL, last_error_code=?, updated_at=?
       WHERE idempotency_key=? AND status='SENDING' AND lease_token=?
       RETURNING id`,
    ).bind(errorCode, now, idempotencyKey, leaseToken).first();
    if (!result) throw new Error("signal_delivery_lease_lost");
  }

  async quarantineUnknown(idempotencyKey, reasonCode) {
    if (!/^[a-z0-9_]{1,64}$/.test(reasonCode ?? "")) throw new TypeError("invalid_reason_code");
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='QUARANTINED', last_error_code=?, updated_at=?
       WHERE idempotency_key=? AND status='UNKNOWN'
       RETURNING id`,
    ).bind(reasonCode, now, idempotencyKey).first();
    return Boolean(result);
  }

  async expireSendingLeasesToUnknown() {
    const now = this.timestamp();
    const result = await this.db.prepare(
      `UPDATE signal_publication_deliveries
       SET status='UNKNOWN', lease_token=NULL, lease_expires_at=NULL,
           next_retry_at=NULL, last_error_code='lease_expired_ambiguous', updated_at=?
       WHERE status='SENDING' AND lease_expires_at <= ?
       RETURNING id`,
    ).bind(now, now).all();
    return result.results.length;
  }
}
