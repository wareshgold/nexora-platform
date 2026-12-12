import { resolveBestSignalOutcomes } from "./signal-best-outcome-resolver.mjs";
import { evaluateSignalPublicationFilter } from "./signal-publication-filter.mjs";
import { reserveSignalResultUpdate } from "./signal-result-followup.mjs";

function compareEvents(a, b) {
  return String(a?.occurredAtUtc ?? "").localeCompare(String(b?.occurredAtUtc ?? "")) ||
    String(a?.eventId ?? "").localeCompare(String(b?.eventId ?? ""));
}

/**
 * Reserve one result reply per public-eligible signal from verified events.
 *
 * This is the only caller of the reply module. The best-result resolver and the
 * publication filter decide what qualifies; this module adds no rule. A signal
 * that is not public-eligible is skipped with the filter reason. The original
 * signal message is never edited.
 *
 * Events must carry `dataClass: "SYNTHETIC"` until a real verified source is
 * approved for this path. The preview module stays read-only and never writes
 * to D1.
 */
export async function reservePublicResultReplies(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_result_reply_request");
  }
  if (!input.db || typeof input.db.prepare !== "function") throw new TypeError("d1_binding_required");
  if (typeof input.textFor !== "function") throw new TypeError("signal_result_update_text_required");
  if (!Array.isArray(input.events)) throw new TypeError("events must be an array");
  if (input.events.some((event) => event?.dataClass !== "SYNTHETIC")) {
    throw new TypeError("synthetic events only until a verified source is approved");
  }

  const outcomes = resolveBestSignalOutcomes([...input.events].sort(compareEvents));
  const replies = [];
  for (const outcome of outcomes) {
    const publication = evaluateSignalPublicationFilter({
      signalId: outcome.signalId,
      verifiedOutcome: outcome,
    });
    if (!publication.publicIndividual.eligible) {
      replies.push(Object.freeze({
        signalId: outcome.signalId,
        reserved: false,
        reason: publication.publicIndividual.reason,
      }));
      continue;
    }
    const update = await reserveSignalResultUpdate({
      db: input.db,
      repository: input.repository,
      originalSignalId: outcome.signalId,
      destinationKey: input.destinationKey,
      outcome,
      text: input.textFor(outcome),
      parseMode: input.parseMode,
    });
    replies.push(Object.freeze({
      ...update,
      signalId: outcome.signalId,
      updateSignalId: update.signalId,
    }));
  }
  return Object.freeze(replies);
}
