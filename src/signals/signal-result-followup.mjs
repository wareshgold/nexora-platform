const RESULT_KINDS = new Set(["RR_REACHED", "RISK_FREE", "LOSS"]);
const DESTINATION_ENV_KEYS = new Set(["PUBLIC_FA", "VIP_FA", "PUBLIC_EN", "VIP_EN"]);
const UPDATE_SCHEMA = "nexora-signal-result-update-v1";

function requiredString(value, field, max = 200) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function validTelegramId(value, field) {
  const text = String(value ?? "");
  if (!/^[1-9][0-9]{0,19}$/.test(text)) throw new TypeError(`invalid_${field}`);
  return text;
}

/**
 * Find the Telegram message of an already-sent signal in one destination.
 *
 * The reply target is read from the original delivery, never assumed. A
 * delivery that is not SENT has no message to reply to, so it returns null.
 */
export async function resolveSignalResultReplyTarget(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_reply_target_request");
  }
  const signalId = requiredString(input.signalId, "signal_id", 200);
  const destinationKey = requiredString(input.destinationKey, "destination_key", 20);
  if (!DESTINATION_ENV_KEYS.has(destinationKey)) throw new TypeError("invalid_destination_key");

  const row = await db.prepare(
    `SELECT e.source_system,e.source_version,e.source_event_id,
            d.telegram_chat_id,d.telegram_message_id
       FROM signal_publication_deliveries d
       JOIN signal_publication_events e ON e.id=d.signal_id
      WHERE d.signal_id=? AND d.destination_key=? AND d.status='SENT'
        AND d.telegram_chat_id IS NOT NULL AND d.telegram_message_id IS NOT NULL`,
  ).bind(signalId, destinationKey).first();
  if (!row) return null;

  return Object.freeze({
    sourceSystem: requiredString(row.source_system, "source_system", 80),
    sourceVersion: requiredString(row.source_version, "source_version", 120),
    sourceEventId: requiredString(row.source_event_id, "source_event_id", 200),
    chatId: requiredString(String(row.telegram_chat_id), "telegram_chat_id", 32),
    messageId: validTelegramId(row.telegram_message_id, "telegram_message_id"),
  });
}

function normalizeOutcome(outcome) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
    throw new TypeError("invalid_result_outcome");
  }
  if (!RESULT_KINDS.has(outcome.kind)) throw new TypeError("invalid_result_kind");
  if (typeof outcome.resultPips !== "number" || !Number.isFinite(outcome.resultPips)) {
    throw new TypeError("invalid_result_pips");
  }
  if (outcome.kind === "RR_REACHED") {
    if (!Number.isInteger(outcome.highestRrReached) ||
        outcome.highestRrReached < 1 || outcome.highestRrReached > 4) {
      throw new TypeError("invalid_highest_rr_reached");
    }
    if (outcome.resultPips <= 0) throw new TypeError("invalid_result_pips_for_target");
  } else if (outcome.kind === "RISK_FREE") {
    if (outcome.resultPips < 0) throw new TypeError("invalid_result_pips_for_risk_free");
  } else if (outcome.resultPips >= 0) {
    throw new TypeError("invalid_result_pips_for_loss");
  }
  return Object.freeze({
    kind: outcome.kind,
    highestRrReached: outcome.kind === "RR_REACHED" ? outcome.highestRrReached : null,
    resultPips: outcome.resultPips,
    pipConventionId: requiredString(outcome.pipConventionId, "pip_convention_id", 120),
    evidenceRefs: Object.freeze(Array.isArray(outcome.evidenceRefs)
      ? outcome.evidenceRefs.map((ref) => requiredString(ref, "evidence_ref", 240))
      : []),
  });
}

/** Stable source event ID for one recorded result of one signal. */
export function signalResultUpdateSourceEventId(originalSourceEventId, outcome) {
  const base = requiredString(originalSourceEventId, "source_event_id", 200);
  const level = outcome.kind === "RR_REACHED" ? `:TP${outcome.highestRrReached}` : "";
  const candidate = `${base}:RESULT:v1:${outcome.kind}${level}`;
  if (candidate.length > 200) throw new TypeError("signal_result_update_event_id_too_long");
  return candidate;
}

/**
 * Build the payload of a result update that replies to the original signal.
 *
 * The original signal message is never edited. The update is a new immutable
 * Outbox event that carries the reply target and the recorded result.
 */
export function buildSignalResultUpdatePayload(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_update_request");
  }
  const originalSignalId = requiredString(input.originalSignalId, "original_signal_id", 200);
  const target = input.replyTarget;
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("invalid_reply_target");
  }
  const text = requiredString(input.text, "text", 4096);
  const outcome = normalizeOutcome(input.outcome);
  const replyToMessageId = validTelegramId(target.messageId, "reply_to_message_id");
  const replyToChatId = requiredString(String(target.chatId), "reply_to_chat_id", 32);
  if (!/^-?[1-9][0-9]{0,19}$/.test(replyToChatId)) throw new TypeError("invalid_reply_to_chat_id");

  const payload = {
    schema: UPDATE_SCHEMA,
    text,
    replyToMessageId,
    replyToChatId,
    result: {
      signalId: originalSignalId,
      kind: outcome.kind,
      highestRrReached: outcome.highestRrReached,
      resultPips: outcome.resultPips,
      pipConventionId: outcome.pipConventionId,
      evidenceRefs: [...outcome.evidenceRefs],
    },
  };
  if (input.parseMode !== undefined) payload.parseMode = requiredString(input.parseMode, "parse_mode", 20);
  return Object.freeze(payload);
}

/**
 * Reserve an Outbox update event that replies to an already-sent signal.
 *
 * No Telegram message is edited. The caller approves and delivers the new
 * event through the normal Outbox path.
 */
export async function reserveSignalResultUpdate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_update_request");
  }
  const repository = input.repository;
  if (!repository || typeof repository.reserveSignal !== "function") {
    throw new TypeError("signal_outbox_repository_required");
  }
  const originalSignalId = requiredString(input.originalSignalId, "original_signal_id", 200);
  const destinationKey = requiredString(input.destinationKey, "destination_key", 20);

  const replyTarget = await resolveSignalResultReplyTarget(input.db, {
    signalId: originalSignalId,
    destinationKey,
  });
  if (!replyTarget) {
    return Object.freeze({
      reserved: false,
      reason: "ORIGINAL_SIGNAL_NOT_SENT_TO_DESTINATION",
      destinationKey,
    });
  }

  const payload = buildSignalResultUpdatePayload({
    originalSignalId,
    replyTarget,
    outcome: input.outcome,
    text: input.text,
    parseMode: input.parseMode,
  });
  const sourceEventId = signalResultUpdateSourceEventId(
    replyTarget.sourceEventId,
    normalizeOutcome(input.outcome),
  );

  const reservation = await repository.reserveSignal({
    sourceSystem: replyTarget.sourceSystem,
    sourceVersion: replyTarget.sourceVersion,
    sourceEventId,
    payload,
  }, [destinationKey]);

  return Object.freeze({
    reserved: true,
    signalId: reservation.signalId,
    sourceEventId,
    destinationKey,
    replyToMessageId: replyTarget.messageId,
    replyToChatId: replyTarget.chatId,
    idempotencyKey: reservation.deliveries[0].idempotency_key,
    status: reservation.deliveries[0].status,
  });
}
