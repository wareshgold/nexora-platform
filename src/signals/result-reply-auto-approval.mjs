import { D1PublicationAuthorizationRepository } from "./d1-publication-authorization-repository.mjs";

/**
 * Automatic delivery authorization for signal result replies.
 *
 * Owner decision 2026-12-12: sending a result reply, or recording the signal
 * result that the reply shows, needs no owner approval. The original signal
 * keeps its own approval path; this module only covers a reply update that
 * carries a recorded result in its payload.
 *
 * It does not send anything. It writes the same durable authorization record
 * the manual path writes, with a system principal and a fixed rule reference,
 * so the existing delivery guard still checks an ACTIVE authorization.
 */

export const RESULT_REPLY_AUTO_APPROVER_ID = "SYSTEM_RESULT_REPLY_V1";
export const RESULT_REPLY_AUTO_APPROVAL_RULE = "owner-rule-20261212-result-reply-no-approval";
const DEFAULT_TTL_MS = 86_400_000;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isResultReplyShape(delivery) {
  return isRecord(delivery) &&
    typeof delivery.sourceEventId === "string" &&
    delivery.sourceEventId.includes(":RESULT:v1:");
}

/**
 * The delivery adapter normalizes the payload before it authorizes a send, so
 * the recorded result may only exist in the stored event. Read it there when
 * the caller does not pass it.
 */
async function recordedResultOf(db, delivery) {
  if (isRecord(delivery.payload) && isRecord(delivery.payload.result)) return delivery.payload.result;
  const row = await db.prepare(
    `SELECT e.payload_json FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.id=?`,
  ).bind(delivery.deliveryId).first();
  if (!row) return null;
  try {
    const payload = JSON.parse(row.payload_json);
    return isRecord(payload) && isRecord(payload.result) ? payload.result : null;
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
    if (!isResultReplyShape(delivery)) return false;
    if (typeof delivery.idempotencyKey !== "string" ||
        !/^nexora-delivery-v1:[a-f0-9]{64}$/.test(delivery.idempotencyKey)) {
      return false;
    }
    const recordedResult = await recordedResultOf(db, delivery);
    if (recordedResult === null) return false;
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
      schema: "nexora-result-reply-auto-approval-v1",
      rule: RESULT_REPLY_AUTO_APPROVAL_RULE,
      approver: RESULT_REPLY_AUTO_APPROVER_ID,
      deliveryId: delivery.deliveryId,
      idempotencyKey: delivery.idempotencyKey,
      destinationKey: delivery.destinationKey,
      sourceEventId: delivery.sourceEventId,
      payloadSha256: delivery.payloadSha256,
      recordedResult,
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
 * Delivery authorizer for the Worker: a result reply is authorized
 * automatically, and every other payload keeps the caller's manual approval
 * check.
 */
export function createResultReplyDeliveryAuthorizer(options = {}) {
  const manualAuthorize = options.manualAuthorize;
  const cache = new Map();

  return async function authorizeDelivery(delivery, context, db) {
    if (!isResultReplyShape(delivery)) {
      return typeof manualAuthorize === "function" ? manualAuthorize(delivery, context, db) : false;
    }
    if (!db || typeof db.prepare !== "function") return false;
    if (!cache.has(db)) {
      cache.set(db, createResultReplyAutoApprover({ ...options, db }));
    }
    return cache.get(db)(delivery);
  };
}
