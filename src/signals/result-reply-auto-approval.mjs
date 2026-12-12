import { D1PublicationAuthorizationRepository } from "./d1-publication-authorization-repository.mjs";

/**
 * Automatic delivery authorization for the signal automation messages.
 *
 * Owner decision 2026-12-12: sending a signal, sending a result reply, or
 * recording a signal result needs no owner approval.
 *
 * A message qualifies only when its own payload carries a `signal` block (an
 * initial signal) or a `result` block (a result update). Every other payload
 * keeps the caller's manual approval path.
 *
 * It does not send anything. It writes the same durable authorization record
 * the manual path writes, with a system principal and a fixed rule reference,
 * so the existing delivery guard still checks an ACTIVE authorization.
 */

export const RESULT_REPLY_AUTO_APPROVER_ID = "SYSTEM_SIGNAL_AUTOMATION_V1";
export const RESULT_REPLY_AUTO_APPROVAL_RULE = "owner-rule-20261212-signal-and-result-no-approval";
const DEFAULT_TTL_MS = 86_400_000;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function messageKindOf(payload) {
  if (!isRecord(payload)) return null;
  if (isRecord(payload.result)) return "RESULT";
  if (isRecord(payload.signal)) return "SIGNAL";
  return null;
}

/**
 * The delivery adapter normalizes the payload before it authorizes a send, so
 * the automation block may only exist in the stored event. Read it there when
 * the caller does not pass it.
 */
async function storedPayloadOf(db, delivery) {
  if (messageKindOf(delivery.payload) !== null) return delivery.payload;
  const row = await db.prepare(
    `SELECT e.payload_json FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.id=?`,
  ).bind(delivery.deliveryId).first();
  if (!row) return null;
  try {
    const payload = JSON.parse(row.payload_json);
    return messageKindOf(payload) === null ? null : payload;
  } catch {
    return null;
  }
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Create the authorizer that the Telegram Outbox delivery route calls before it
 * claims an attempt. It returns true only when a durable ACTIVE authorization
 * for this exact delivery exists after the call.
 */
export function createResultReplyAutoApprover(options = {}) {
  const db = options.db;
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  const now = options.now ?? (() => new Date().toISOString());
  const newId = options.newId ?? (() => crypto.randomUUID());
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 60_000) throw new TypeError("invalid_authorization_ttl");
  const repository = options.repository ?? new D1PublicationAuthorizationRepository(db, { now, newId });

  return async function authorizeResultReply(delivery) {
    if (!isRecord(delivery)) return false;
    if (typeof delivery.idempotencyKey !== "string" ||
        !/^nexora-delivery-v1:[a-f0-9]{64}$/.test(delivery.idempotencyKey)) {
      return false;
    }
    const payload = await storedPayloadOf(db, delivery);
    if (payload === null) return false;
    const context = {
      deliveryId: delivery.deliveryId,
      idempotencyKey: delivery.idempotencyKey,
      destinationKey: delivery.destinationKey,
      sourceSystem: delivery.sourceSystem,
      sourceVersion: delivery.sourceVersion,
      sourceEventId: delivery.sourceEventId,
      payloadSha256: delivery.payloadSha256,
    };

    if (await repository.reserveForDelivery(context, RESULT_REPLY_AUTO_APPROVER_ID)) return true;

    const authorizedAtUtc = now();
    const expiresAtUtc = new Date(Date.parse(authorizedAtUtc) + ttlMs).toISOString();
    const evidence = {
      schema: "nexora-signal-automation-auto-approval-v1",
      rule: RESULT_REPLY_AUTO_APPROVAL_RULE,
      approver: RESULT_REPLY_AUTO_APPROVER_ID,
      messageKind: messageKindOf(payload),
      deliveryId: delivery.deliveryId,
      idempotencyKey: delivery.idempotencyKey,
      destinationKey: delivery.destinationKey,
      sourceEventId: delivery.sourceEventId,
      payloadSha256: delivery.payloadSha256,
      recordedResult: isRecord(payload.result) ? payload.result : null,
      recordedSignal: isRecord(payload.signal) ? payload.signal : null,
      authorizedAtUtc,
      expiresAtUtc,
    };
    const approvalEvidenceJson = JSON.stringify(evidence);
    const approvalEvidenceSha256 = await sha256Hex(approvalEvidenceJson);

    await repository.createAuthorization({
      ...context,
      authorizedByPrincipalId: RESULT_REPLY_AUTO_APPROVER_ID,
      authorizedAtUtc,
      expiresAtUtc,
      approvalEvidenceJson,
      approvalEvidenceSha256,
    });
    return repository.reserveForDelivery(context, RESULT_REPLY_AUTO_APPROVER_ID);
  };
}

/**
 * Delivery authorizer for the Worker: a signal or result message is authorized
 * automatically, and every other payload keeps the caller's manual approval
 * check.
 */
export function createResultReplyDeliveryAuthorizer(options = {}) {
  const manualAuthorize = options.manualAuthorize;
  const cache = new Map();

  return async function authorizeDelivery(delivery, context, db) {
    if (!db || typeof db.prepare !== "function") {
      return typeof manualAuthorize === "function" ? manualAuthorize(delivery, context, db) : false;
    }
    if (!cache.has(db)) {
      cache.set(db, createResultReplyAutoApprover({ ...options, db }));
    }
    if (await cache.get(db)(delivery)) return true;
    return typeof manualAuthorize === "function" ? manualAuthorize(delivery, context, db) : false;
  };
}
