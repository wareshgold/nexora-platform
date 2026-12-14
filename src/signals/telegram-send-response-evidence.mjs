const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isPositiveInteger = (value) => Number.isSafeInteger(value) && value > 0;
const isSafeInteger = (value) => Number.isSafeInteger(value);

function validAttemptContext(context) {
  return isRecord(context) &&
    typeof context.attemptId === "string" && context.attemptId.length > 0 &&
    typeof context.deliveryId === "string" && context.deliveryId.length > 0 &&
    typeof context.destinationKey === "string" && context.destinationKey.length > 0 &&
    isSafeInteger(context.expectedChatId) &&
    typeof context.expectedChatType === "string" && context.expectedChatType.length > 0 &&
    typeof context.payloadSha256 === "string" && /^[a-f0-9]{64}$/i.test(context.payloadSha256);
}

/**
 * Pure classifier for a completed Telegram Bot API sendMessage response.
 * It performs no network I/O, persistence, retry, or state mutation.
 */
export function classifyTelegramSendResponse(input) {
  if (!isRecord(input)) throw new TypeError("invalid_input");
  const { httpStatus, bodyComplete, body, attemptContext } = input;
  if (!Number.isInteger(httpStatus) || httpStatus < 100 || httpStatus > 599 ||
      typeof bodyComplete !== "boolean") {
    throw new TypeError("invalid_transport_fields");
  }

  if (!bodyComplete) {
    return { outcome: "AMBIGUOUS", reason: "INCOMPLETE_RESPONSE_BODY", retryAfterSeconds: null };
  }
  if (!isRecord(body)) {
    return { outcome: "AMBIGUOUS", reason: "MALFORMED_RESPONSE_ENVELOPE", retryAfterSeconds: null };
  }
  if (typeof body.ok !== "boolean") {
    return { outcome: "AMBIGUOUS", reason: "MISSING_OR_INVALID_OK", retryAfterSeconds: null };
  }

  if (body.ok === false) {
    if (httpStatus >= 200 && httpStatus < 300) {
      return { outcome: "AMBIGUOUS", reason: "HTTP_ENVELOPE_CONTRADICTION", retryAfterSeconds: null };
    }
    if (httpStatus >= 500) {
      return { outcome: "AMBIGUOUS", reason: "SERVER_ERROR_ACCEPTANCE_UNCERTAIN", retryAfterSeconds: null };
    }
    if (httpStatus < 400) {
      return { outcome: "AMBIGUOUS", reason: "HTTP_ENVELOPE_CONTRADICTION", retryAfterSeconds: null };
    }
    const retryAfter = body.parameters?.retry_after;
    const retryAfterSeconds = isPositiveInteger(retryAfter) ? retryAfter : null;
    return {
      outcome: "DEFINITELY_REJECTED",
      reason: retryAfterSeconds === null ? "TELEGRAM_API_REJECTION" : "FLOOD_CONTROL_REJECTION",
      retryAfterSeconds,
    };
  }

  if (httpStatus < 200 || httpStatus >= 300) {
    return { outcome: "AMBIGUOUS", reason: "HTTP_ENVELOPE_CONTRADICTION", retryAfterSeconds: null };
  }
  if (!validAttemptContext(attemptContext)) {
    return { outcome: "AMBIGUOUS", reason: "MISSING_OR_INVALID_ATTEMPT_CONTEXT", retryAfterSeconds: null };
  }

  const message = body.result;
  if (!isRecord(message) || !isPositiveInteger(message.message_id) ||
      !isRecord(message.chat) || !isSafeInteger(message.chat.id) ||
      !isPositiveInteger(message.date)) {
    return { outcome: "AMBIGUOUS", reason: "INCOMPLETE_MESSAGE_IDENTITY", retryAfterSeconds: null };
  }
  if (message.chat.id !== attemptContext.expectedChatId) {
    return { outcome: "QUARANTINED", reason: "CHAT_ID_MISMATCH", retryAfterSeconds: null };
  }
  if (message.chat.type !== attemptContext.expectedChatType) {
    return { outcome: "QUARANTINED", reason: "CHAT_TYPE_MISMATCH", retryAfterSeconds: null };
  }

  return {
    outcome: "ACCEPTED",
    reason: "VALIDATED_TELEGRAM_MESSAGE",
    retryAfterSeconds: null,
    identity: {
      attemptId: attemptContext.attemptId,
      deliveryId: attemptContext.deliveryId,
      destinationKey: attemptContext.destinationKey,
      payloadSha256: attemptContext.payloadSha256,
      chatId: message.chat.id,
      messageId: message.message_id,
      chatType: message.chat.type,
      date: message.date,
    },
  };
}

/** Composite identity: Telegram message_id is unique only within its chat. */
export function telegramMessageIdentityKey(chatId, messageId) {
  if (!isSafeInteger(chatId) || !isPositiveInteger(messageId)) {
    throw new TypeError("invalid_telegram_message_identity");
  }
  return `${chatId}:${messageId}`;
}

/**
 * Pure late-response eligibility gate. It never sends or changes persistence.
 * Durable attempt context and an exact attempt match are mandatory.
 */
export function classifyLateTelegramSuccess(input) {
  if (!isRecord(input)) throw new TypeError("invalid_late_reconciliation_input");
  const {
    deliveryStatus,
    deliveryId,
    currentAttemptId,
    attemptId,
    attemptState,
    newerAttemptExists,
    durableAttemptContext,
    responseClassification,
    conflictingEvidence,
  } = input;

  if (deliveryStatus !== "UNKNOWN" || typeof deliveryId !== "string" || !deliveryId ||
      typeof currentAttemptId !== "string" || typeof attemptId !== "string" ||
      typeof attemptState !== "string" || typeof newerAttemptExists !== "boolean" ||
      typeof durableAttemptContext !== "boolean" || typeof conflictingEvidence !== "boolean" ||
      !isRecord(responseClassification)) {
    return "DEFERRED";
  }
  if (conflictingEvidence || newerAttemptExists ||
      currentAttemptId !== attemptId ||
      !["EXPIRED_UNKNOWN", "AMBIGUOUS"].includes(attemptState)) {
    return "QUARANTINED";
  }
  if (!durableAttemptContext || responseClassification.outcome !== "ACCEPTED" ||
      responseClassification.identity?.attemptId !== attemptId ||
      responseClassification.identity?.deliveryId !== deliveryId) {
    return "DEFERRED";
  }
  return "RECONCILE_CANDIDATE";
}

/** Pure conflict check for the chat-scoped Telegram message identity. */
export function classifyTelegramMessageIdentityClaim(identity, existingClaims) {
  if (!isRecord(identity) || !isSafeInteger(identity.chatId) ||
      !isPositiveInteger(identity.messageId) ||
      typeof identity.deliveryId !== "string" || !identity.deliveryId ||
      typeof identity.attemptId !== "string" || !identity.attemptId ||
      !Array.isArray(existingClaims)) {
    throw new TypeError("invalid_message_identity_claim");
  }
  const matches = existingClaims.filter((claim) =>
    isRecord(claim) &&
    claim.chatId === identity.chatId &&
    claim.messageId === identity.messageId
  );
  if (matches.length === 0) return "NEW_IDENTITY";
  if (matches.every((claim) =>
    claim.deliveryId === identity.deliveryId &&
    claim.attemptId === identity.attemptId
  )) return "IDEMPOTENT_DUPLICATE";
  return "QUARANTINED";
}
