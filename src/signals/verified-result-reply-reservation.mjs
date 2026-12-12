import { resolveBestSignalOutcomes } from "./signal-best-outcome-resolver.mjs";
import { evaluateSignalPublicationFilter } from "./signal-publication-filter.mjs";
import { reserveSignalResultUpdate } from "./signal-result-followup.mjs";

const AUDIENCES = new Set(["PUBLIC", "VIP"]);

function compareEvents(a, b) {
  return String(a?.occurredAtUtc ?? "").localeCompare(String(b?.occurredAtUtc ?? "")) ||
    String(a?.eventId ?? "").localeCompare(String(b?.eventId ?? ""));
}

function normalizeDestinations(destinations) {
  if (destinations === undefined) return [{ destinationKey: "PUBLIC_FA", audience: "PUBLIC" }];
  if (!Array.isArray(destinations) || destinations.length < 1 || destinations.length > 4) {
    throw new TypeError("invalid_result_reply_destinations");
  }
  const seen = new Set();
  return destinations.map((item) => {
    const destinationKey = item?.destinationKey;
    const audience = item?.audience;
    if (typeof destinationKey !== "string" || !destinationKey || !AUDIENCES.has(audience)) {
      throw new TypeError("invalid_result_reply_destinations");
    }
    // The channel name must match its audience, so a public channel can never
    // receive a loss reply through a caller mistake.
    if (destinationKey.split("_")[0] !== audience) {
      throw new TypeError("result_reply_audience_mismatch");
    }
    if (seen.has(destinationKey)) throw new TypeError("invalid_result_reply_destinations");
    seen.add(destinationKey);
    return Object.freeze({ destinationKey, audience });
  });
}

/**
 * Reserve one result reply per destination from verified results.
 *
 * This is the only caller of the reply module. The best-result resolver and the
 * publication filter decide who qualifies: VIP receives every signal, and the
 * public channel receives TP1 or higher. This module adds no rule.
 *
 * The original signal message is never edited. Each reply replies to the
 * original message of the same destination, so a destination without a sent
 * original is skipped.
 *
 * Events must carry `dataClass: "SYNTHETIC"` until a real verified source is
 * approved for this path. The preview module stays read-only and never writes
 * to D1.
 */
export async function reserveResultReplies(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_reply_request");
  }
  if (!input.db || typeof input.db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (typeof input.textFor !== "function") throw new TypeError("signal_result_update_text_required");
  if (!Array.isArray(input.events)) throw new TypeError("events must be an array");
  if (input.events.some((event) => event?.dataClass !== "SYNTHETIC")) {
    throw new TypeError("synthetic events only until a verified source is approved");
  }
  const destinations = normalizeDestinations(input.destinations);

  const outcomes = resolveBestSignalOutcomes([...input.events].sort(compareEvents));
  const replies = [];
  for (const outcome of outcomes) {
    const publication = evaluateSignalPublicationFilter({
      signalId: outcome.signalId,
      verifiedOutcome: outcome,
    });
    for (const destination of destinations) {
      const gate = destination.audience === "VIP"
        ? publication.vip
        : publication.publicIndividual;
      if (!gate.eligible) {
        replies.push(Object.freeze({
          signalId: outcome.signalId,
          destinationKey: destination.destinationKey,
          reserved: false,
          reason: gate.reason,
        }));
        continue;
      }
      const update = await reserveSignalResultUpdate({
        db: input.db,
        repository: input.repository,
        originalSignalId: outcome.signalId,
        destinationKey: destination.destinationKey,
        outcome,
        text: input.textFor(outcome, destination.destinationKey),
        parseMode: input.parseMode,
      });
      replies.push(Object.freeze({
        ...update,
        signalId: outcome.signalId,
        updateSignalId: update.signalId,
      }));
    }
  }
  return Object.freeze(replies);
}
