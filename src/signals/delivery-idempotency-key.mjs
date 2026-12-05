/**
 * Deterministic delivery identity for NEXORA signal publication.
 *
 * This creates an idempotency key only. It does not reserve a database row,
 * send Telegram messages, or guarantee exactly-once delivery.
 *
 * The source event ID must be immutable and source-originated. The destination
 * ID must identify one exact approved channel, not merely "fa" or "en".
 */

const REQUIRED_FIELDS = Object.freeze([
  "sourceSystem",
  "sourceVersion",
  "sourceEventId",
  "destinationId",
]);

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value) {
    throw new TypeError(`${field} must be a non-empty, trimmed string`);
  }
  return value;
}

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * @param {{
 *   sourceSystem: string,
 *   sourceVersion: string,
 *   sourceEventId: string,
 *   destinationId: string
 * }} identity
 * @returns {Promise<string>} "nexora-delivery-v1:" + lowercase SHA-256 hex
 */
export async function createSignalDeliveryIdempotencyKey(identity) {
  if (!identity || typeof identity !== "object" || Array.isArray(identity)) {
    throw new TypeError("identity must be an object");
  }

  const normalized = {};
  for (const field of REQUIRED_FIELDS) {
    normalized[field] = requireNonEmptyString(identity[field], field);
  }

  const canonical = JSON.stringify([
    "nexora-signal-delivery",
    1,
    normalized.sourceSystem,
    normalized.sourceVersion,
    normalized.sourceEventId,
    normalized.destinationId,
  ]);

  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(canonical),
  );

  return `nexora-delivery-v1:${toHex(new Uint8Array(digest))}`;
}
