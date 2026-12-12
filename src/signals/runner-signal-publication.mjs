import { adaptV31RunnerSignalCandidates } from "./v31-runner-signal-adapter.mjs";
import { projectGoldRrPriceLevels } from "../reporting/gold-rr-price-projection.mjs";
import { renderEnglishGoldInitialSignal } from "../reporting/english-gold-message-renderer.mjs";
import { renderPersianGoldInitialSignal } from "../reporting/persian-gold-message-renderer.mjs";

/**
 * Publish a new NEXORA signal from stored Runner evidence.
 *
 * It reads `runner_lifecycle_event_evidence` read-only. Only a valid CANDIDATE
 * with one accepted, ticket-backed, demo order result becomes a signal, and the
 * existing V3.1 adapter decides that. Nothing is sent here; the Outbox delivery
 * route sends later.
 *
 * The initial signal text is the existing Persian/English renderer format.
 * RR1-RR4 prices follow from Entry, SL and TP.
 *
 * Owner rule: VIP and public both receive the initial signal. The public
 * channel is no longer a results-only showcase; it receives the signal too,
 * and any result is sent as a reply to that same message.
 */

const DEFAULT_DESTINATIONS = Object.freeze(["VIP_FA", "VIP_EN", "PUBLIC_FA", "PUBLIC_EN"]);
const SOURCE_SYSTEM = "SP2L_V3_1_RUNNER";
const SOURCE_VERSION = "V31-LIVE-1";
const MAX_EVENTS = 5000;

function requiredString(value, field, max) {
  if (typeof value !== "string" || value.length === 0 || value.trim() !== value || value.length > max) {
    throw new TypeError(`invalid_${field}`);
  }
  return value;
}

function priceText(value) {
  return Number(value).toFixed(2);
}

function textForSignal(signal, destinationKey) {
  const levels = projectGoldRrPriceLevels({
    direction: signal.direction,
    theoreticalEntry: signal.entry,
    stopLoss: signal.sl,
    risk: signal.risk,
    theoreticalTakeProfit: signal.tp,
    digits: 2,
  });
  const view = {
    signalId: signal.signalId,
    direction: signal.direction,
    entry: priceText(signal.entry),
    stopLoss: priceText(signal.sl),
    rr1: levels.rr1,
    rr2: levels.rr2,
    rr3: levels.rr3,
    rr4: levels.rr4,
  };
  return destinationKey.endsWith("_EN")
    ? renderEnglishGoldInitialSignal(view)
    : renderPersianGoldInitialSignal(view);
}

/**
 * Reserve an Outbox signal event for each accepted Runner candidate.
 * Repeating a run returns the same events; nothing is duplicated.
 */
export async function publishRunnerSignals(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_signal_publication_request");
  }
  const db = input.db;
  if (!db || typeof db.prepare !== "function") throw new TypeError("d1_binding_required");
  const repository = input.repository;
  if (!repository || typeof repository.reserveSignal !== "function") {
    throw new TypeError("signal_outbox_repository_required");
  }
  const serverNamespace = requiredString(input.serverNamespace, "server_namespace", 160);
  const accountFingerprint = requiredString(input.accountFingerprint, "account_fingerprint", 128);
  if (!/^sha256:[a-f0-9]{64}$/.test(accountFingerprint)) throw new TypeError("invalid_account_fingerprint");
  const destinations = input.destinations ?? DEFAULT_DESTINATIONS;

  const rows = await db.prepare(
    `SELECT raw_event_json FROM runner_lifecycle_event_evidence
      WHERE server_namespace=? AND account_fingerprint=?
      ORDER BY source_ts_utc,id
      LIMIT ${MAX_EVENTS + 1}`,
  ).bind(serverNamespace, accountFingerprint).all();
  const rawRows = rows?.results ?? [];
  if (rawRows.length > MAX_EVENTS) {
    return Object.freeze({ status: "QUERY_LIMIT_EXCEEDED", published: Object.freeze([]) });
  }
  if (rawRows.length === 0) {
    return Object.freeze({ status: "NO_RUNNER_EVENTS", published: Object.freeze([]) });
  }

  const adapted = adaptV31RunnerSignalCandidates(
    rawRows.map((row) => JSON.parse(row.raw_event_json)),
  );
  const accepted = adapted.signals.filter(
    (signal) => signal.status === "ORDER_ACCEPTED_SIGNAL_CANDIDATE",
  );

  const published = [];
  const skipped = [];
  for (const signal of accepted) {
    let texts;
    try {
      const view = { ...signal.signal, signalId: signal.signalId };
      texts = destinations.map((destinationKey) => ({
        destinationKey,
        ...textForSignal(view, destinationKey),
      }));
    } catch (error) {
      skipped.push(Object.freeze({
        signalId: signal.signalId,
        reason: error instanceof Error ? error.message : "SIGNAL_RENDER_FAILED",
      }));
      continue;
    }
    if (texts.length === 0) continue;

    const payloadByDestination = new Map(texts.map((item) => [item.destinationKey, item]));
    const first = texts[0];
    const payload = {
      text: first.text,
      parseMode: first.parseMode,
      signal: {
        signalId: signal.signalId,
        direction: signal.signal.direction,
        entry: priceText(signal.signal.entry),
        stopLoss: priceText(signal.signal.sl),
        takeProfit: priceText(signal.signal.tp),
        brokerOrderTicket: signal.source.brokerOrderTicket,
      },
    };
    // Each destination has its own text, so it needs its own event identity.
    for (const item of texts) {
      const destinationPayload = {
        ...payload,
        text: payloadByDestination.get(item.destinationKey).text,
      };
      // One event per destination: each channel has its own text, and a result
      // reply must reply to the message of its own channel.
      const sourceEventId = `${signal.signalId}:SIGNAL:v1:${item.destinationKey}`;
      try {
        const reservation = await repository.reserveSignal({
          sourceSystem: SOURCE_SYSTEM,
          sourceVersion: SOURCE_VERSION,
          sourceEventId,
          payload: destinationPayload,
        }, [item.destinationKey]);
        published.push(Object.freeze({
          signalId: signal.signalId,
          destinationKey: item.destinationKey,
          sourceEventId,
          eventId: reservation.signalId,
          idempotencyKey: reservation.deliveries[0].idempotency_key,
          status: reservation.deliveries[0].status,
        }));
      } catch (error) {
        const code = typeof error?.message === "string" && /^[a-z0-9_]+$/.test(error.message)
          ? error.message
          : "SIGNAL_RESERVATION_FAILED";
        skipped.push(Object.freeze({
          signalId: signal.signalId, destinationKey: item.destinationKey, reason: code,
        }));
      }
    }
  }

  return Object.freeze({
    status: "OK",
    candidates: accepted.length,
    published: Object.freeze(published),
    skipped: Object.freeze(skipped),
  });
}
