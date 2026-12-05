const OUTCOMES = new Set([
  "NOT_ATTEMPTED_PROVEN",
  "DEFINITELY_REJECTED",
  "ACCEPTED",
  "AMBIGUOUS",
  "NOT_RECORDED",
]);

/**
 * Research-only classifier for the observed V3.1 local-outbox/Telegram boundary.
 *
 * This function does not send, retry, reconcile, or mutate any runtime state.
 * It classifies supplied evidence conservatively. In particular, an outbox row
 * alone does not prove that a send was never attempted.
 */
export function classifyV31DealDeliveryEvidence(evidence) {
  if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
    throw new TypeError("invalid_evidence");
  }
  const {
    outboxPresent,
    telegramOutcome,
    journalTelegramSuccess,
    deliveredMarkerPersisted,
    retryableRejection,
  } = evidence;

  if (typeof outboxPresent !== "boolean" ||
      typeof journalTelegramSuccess !== "boolean" ||
      typeof deliveredMarkerPersisted !== "boolean" ||
      typeof retryableRejection !== "boolean" ||
      !OUTCOMES.has(telegramOutcome)) {
    throw new TypeError("invalid_delivery_evidence_fields");
  }

  if (telegramOutcome === "ACCEPTED" ||
      journalTelegramSuccess ||
      deliveredMarkerPersisted) {
    return "DO_NOT_RESEND_RECONCILE_LOCAL_STATE";
  }

  if (outboxPresent &&
      telegramOutcome === "NOT_ATTEMPTED_PROVEN") {
    return "SAFE_TO_SEND";
  }

  if (outboxPresent &&
      telegramOutcome === "DEFINITELY_REJECTED" &&
      retryableRejection) {
    return "SAFE_TO_RETRY";
  }

  return "UNKNOWN_NO_AUTOMATIC_RESEND";
}
