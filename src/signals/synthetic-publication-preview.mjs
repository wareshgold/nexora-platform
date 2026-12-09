import { resolveBestSignalOutcomes } from "./signal-best-outcome-resolver.mjs";
import { evaluateSignalPublicationFilter } from "./signal-publication-filter.mjs";

function compareEvents(a, b) {
  return String(a?.occurredAtUtc ?? "").localeCompare(String(b?.occurredAtUtc ?? "")) ||
    String(a?.eventId ?? "").localeCompare(String(b?.eventId ?? ""));
}

/**
 * Build a deterministic, synthetic-only review projection.
 * This deliberately has no Worker route, D1 access, Telegram adapter, or
 * Runner integration. Inputs must be explicitly marked SYNTHETIC.
 */
export function buildSyntheticSignalPublicationPreview(events) {
  if (!Array.isArray(events)) throw new TypeError("events must be an array");
  if (events.some((event) => event?.dataClass !== "SYNTHETIC")) {
    throw new TypeError("synthetic preview accepts SYNTHETIC events only");
  }

  const orderedEvents = [...events].sort(compareEvents);
  const outcomes = resolveBestSignalOutcomes(orderedEvents);
  const outcomeById = new Map(outcomes.map((outcome) => [outcome.signalId, outcome]));
  const signalIds = [...new Set(orderedEvents
    .map((event) => event?.signalId)
    .filter((id) => typeof id === "string" && id.trim()))].sort();

  const signals = signalIds.map((signalId) => {
    const timeline = orderedEvents
      .filter((event) => event.signalId === signalId)
      .map((event) => Object.freeze({
        eventId: event.eventId ?? null,
        occurredAtUtc: event.occurredAtUtc ?? null,
        kind: event.kind ?? "UNKNOWN",
        status: event.status ?? "UNVERIFIED",
        resultPips: Number.isFinite(event.resultPips) ? event.resultPips : null,
        rrLevel: Number.isInteger(event.rrLevel) ? event.rrLevel : null,
        evidenceRefs: Array.isArray(event.evidenceRefs) ? [...event.evidenceRefs] : [],
      }));
    const bestOutcome = outcomeById.get(signalId) ?? {
      signalId, status: "UNCLASSIFIED", reason: "NO_RESOLVABLE_OUTCOME",
    };
    const publication = evaluateSignalPublicationFilter({ signalId, verifiedOutcome: bestOutcome });
    return Object.freeze({ signalId, timeline, bestOutcome, publication });
  });

  return Object.freeze({
    schema: "nexora-synthetic-publication-preview-v1",
    dataClass: "SYNTHETIC",
    mode: "PREVIEW_ONLY_NO_DELIVERY",
    generatedFromEventCount: orderedEvents.length,
    signalCount: signals.length,
    summary: Object.freeze({
      vipIncluded: signals.filter((item) => item.publication.vip.eligible).length,
      dailyReportIncluded: signals.filter((item) => item.publication.publicDailyReport.include).length,
      publicIndividualEligible: signals.filter((item) => item.publication.publicIndividual.eligible).length,
      quarantined: signals.filter((item) => item.publication.quarantine).length,
      unclassified: signals.filter((item) => item.bestOutcome.status === "UNCLASSIFIED").length,
      ambiguous: signals.filter((item) => item.bestOutcome.status === "AMBIGUOUS").length,
    }),
    signals,
  });
}
