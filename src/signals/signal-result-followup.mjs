const RESULT_KINDS = new Set(["RR_REACHED", "RISK_FREE", "LOSS"]);

function requireString(value, field, max = 200) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function telegramId(value, field, allowNegative = false) {
  const text = String(value ?? "");
  const pattern = allowNegative ? /^-?[1-9][0-9]{0,19}$/ : /^[1-9][0-9]{0,19}$/;
  if (!pattern.test(text)) throw new TypeError(`invalid_${field}`);
  return text;
}

/**
 * Record one resolved result. A target level must be 1-4 with positive pips,
 * Risk Free must not be negative, and a stop loss must be negative.
 */
function recordResult(outcome) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
    throw new TypeError("invalid_result_outcome");
  }
  if (!RESULT_KINDS.has(outcome.kind)) throw new TypeError("invalid_result_kind");
  if (typeof outcome.resultPips !== "number" || !Number.isFinite(outcome.resultPips)) {
    throw new TypeError("invalid_result_pips");
  }
  const pipsAreValid = outcome.kind === "RR_REACHED" ? outcome.resultPips > 0
    : outcome.kind === "RISK_FREE" ? outcome.resultPips >= 0
    : outcome.resultPips < 0;
  if (!pipsAreValid) throw new TypeError("invalid_result_pips_for_kind");

  const level = outcome.highestRrReached;
  if (outcome.kind === "RR_REACHED" && !(Number.isInteger(level) && level >= 1 && level <= 4)) {
    throw new TypeError("invalid_highest_rr_reached");
  }

  return Object.freeze({
    kind: outcome.kind,
    highestRrReached: outcome.kind === "RR_REACHED" ? level : null,
    resultPips: outcome.resultPips,
    pipConventionId: requireString(outcome.pipConventionId, "pip_convention_id", 120),
    evidenceRefs: Object.freeze((Array.isArray(outcome.evidenceRefs) ? outcome.evidenceRefs : [])
      .map((ref) => requireString(ref, "evidence_ref", 240))),
  });
}

/**
 * Find the Telegram message of an already-sent signal in one destination.
 * A delivery that is not SENT has no message to reply to, so it returns null.
 */
export async function resolveSignalResultReplyTarget(db, input) {
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_reply_target_request");
  }
  const signalId = requireString(input.signalId, "signal_id", 200);
  const destinationKey = requireString(input.destinationKey, "destination_key", 20);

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
    sourceSystem: requireString(row.source_system, "source_system", 80),
    sourceVersion: requireString(row.source_version, "source_version", 120),
    sourceEventId: requireString(row.source_event_id, "source_event_id", 200),
    chatId: telegramId(row.telegram_chat_id, "telegram_chat_id", true),
    messageId: telegramId(row.telegram_message_id, "telegram_message_id"),
  });
}

/**
 * Stable source event ID for one recorded result of one signal in one
 * destination. The destination is required because each channel has its own
 * reply target and message text, so the two updates are different events.
 */
export function signalResultUpdateSourceEventId(originalSourceEventId, outcome, destinationKey) {
  const base = requireString(originalSourceEventId, "source_event_id", 200);
  const destination = requireString(destinationKey, "destination_key", 20);
  const level = outcome.kind === "RR_REACHED" ? `:TP${outcome.highestRrReached}` : "";
  const candidate = `${base}:RESULT:v1:${destination}:${outcome.kind}${level}`;
  if (candidate.length > 200) throw new TypeError("signal_result_update_event_id_too_long");
  return candidate;
}

/**
 * Payload of a result update that replies to the original signal. The original
 * message is never edited. The reply target and the recorded result live in
 * this new immutable Outbox event.
 */
export function buildSignalResultUpdatePayload(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_update_request");
  }
  const originalSignalId = requireString(input.originalSignalId, "original_signal_id", 200);
  const target = input.replyTarget;
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("invalid_reply_target");
  }
  const result = recordResult(input.outcome);

  const payload = {
    text: requireString(input.text, "text", 4096),
    replyToMessageId: telegramId(target.messageId, "reply_to_message_id"),
    replyToChatId: telegramId(target.chatId, "reply_to_chat_id", true),
    result: { signalId: originalSignalId, ...result },
  };
  if (input.parseMode !== undefined) payload.parseMode = requireString(input.parseMode, "parse_mode", 20);
  return Object.freeze(payload);
}

/**
 * Reserve a standalone result post for a destination that never received the
 * original signal.
 *
 * The public channel is a results showcase, so it receives no initial signal.
 * Its first message is this result post, which is honest: it names the result
 * and the pips of a signal the reader did not see at entry time. No message is
 * edited and no reply points at a message that does not exist.
 */
export async function reserveSignalResultPost(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_post_request");
  }
  const repository = input.repository;
  if (!repository || typeof repository.reserveSignal !== "function") {
    throw new TypeError("signal_outbox_repository_required");
  }
  const originalSignalId = requireString(input.originalSignalId, "original_signal_id", 200);
  const destinationKey = requireString(input.destinationKey, "destination_key", 20);
  const outcome = recordResult(input.outcome);

  const original = await input.db.prepare(
    `SELECT source_system,source_version,source_event_id
       FROM signal_publication_events WHERE id=?`,
  ).bind(originalSignalId).first();
  if (!original) return Object.freeze({ reserved: false, reason: "ORIGINAL_SIGNAL_NOT_FOUND", destinationKey });

  const baseSourceEventId = input.sourceEventBaseId === undefined
    ? original.source_event_id
    : requireString(input.sourceEventBaseId, "source_event_base_id", 200);
  const sourceEventId = signalResultUpdateSourceEventId(baseSourceEventId, outcome, destinationKey);
  const payload = {
    text: requireString(input.text, "text", 4096),
    result: { signalId: originalSignalId, ...outcome },
  };
  if (input.parseMode !== undefined) payload.parseMode = requireString(input.parseMode, "parse_mode", 20);
  const reservation = await repository.reserveSignal({
    sourceSystem: original.source_system,
    sourceVersion: original.source_version,
    sourceEventId,
    payload,
  }, [destinationKey]);

  return Object.freeze({
    reserved: true,
    standalone: true,
    signalId: reservation.signalId,
    sourceEventId,
    destinationKey,
    idempotencyKey: reservation.deliveries[0].idempotency_key,
    status: reservation.deliveries[0].status,
  });
}

/**
 * Reserve an Outbox update event that replies to an already-sent signal.
 * No message is edited. The caller approves and delivers the new event.
 */
export async function reserveSignalResultUpdate(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_update_request");
  }
  const repository = input.repository;
  if (!repository || typeof repository.reserveSignal !== "function") {
    throw new TypeError("signal_outbox_repository_required");
  }
  const originalSignalId = requireString(input.originalSignalId, "original_signal_id", 200);
  const destinationKey = requireString(input.destinationKey, "destination_key", 20);
  const outcome = recordResult(input.outcome);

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

  const sourceEventId = signalResultUpdateSourceEventId(replyTarget.sourceEventId, outcome, destinationKey);
  const reservation = await repository.reserveSignal({
    sourceSystem: replyTarget.sourceSystem,
    sourceVersion: replyTarget.sourceVersion,
    sourceEventId,
    payload: buildSignalResultUpdatePayload({
      originalSignalId,
      replyTarget,
      outcome,
      text: input.text,
      parseMode: input.parseMode,
    }),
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
