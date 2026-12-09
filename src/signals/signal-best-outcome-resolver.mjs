function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueEvidence(events) {
  return [...new Set(events.flatMap((event) => event.evidenceRefs))].sort();
}

/**
 * Resolve best outcome independently for each signal ID.
 *
 * This resolver consumes terminal/milestone events already verified by an
 * upstream source resolver. It deliberately ignores interim excursions such
 * as +10 pips and never derives RR touches, fills, pip values, or trade logic.
 * A verified RR milestone outranks any later stop-loss observation; among
 * RR milestones, the highest RR1-RR4 wins.
 */
export function resolveBestSignalOutcomes(events) {
  if (!Array.isArray(events)) throw new TypeError("events must be an array");

  const bySignal = new Map();
  for (const event of events) {
    if (!isRecord(event) || typeof event.signalId !== "string" || !event.signalId.trim()) continue;
    if (!bySignal.has(event.signalId)) bySignal.set(event.signalId, []);
    bySignal.get(event.signalId).push(event);
  }

  return [...bySignal.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([signalId, rows]) => {
    const verified = rows.filter((event) =>
      event.status === "VERIFIED" &&
      Array.isArray(event.evidenceRefs) &&
      event.evidenceRefs.length > 0 &&
      event.evidenceRefs.every((ref) => typeof ref === "string" && ref.trim()) &&
      typeof event.pipConventionId === "string" && event.pipConventionId.trim() &&
      typeof event.resultPips === "number" && Number.isFinite(event.resultPips)
    );

    const rrEvents = verified.filter((event) =>
      event.kind === "RR_REACHED" &&
      Number.isInteger(event.rrLevel) && event.rrLevel >= 1 && event.rrLevel <= 4 &&
      event.resultPips > 0
    );

    if (rrEvents.length > 0) {
      const highestLevel = Math.max(...rrEvents.map((event) => event.rrLevel));
      const bestEvents = rrEvents.filter((event) => event.rrLevel === highestLevel);
      const pips = new Set(bestEvents.map((event) => event.resultPips));
      const conventions = new Set(bestEvents.map((event) => event.pipConventionId));
      if (pips.size !== 1 || conventions.size !== 1) {
        return Object.freeze({ signalId, status: "AMBIGUOUS", reason: "CONFLICTING_EVIDENCE_FOR_HIGHEST_RR" });
      }
      return Object.freeze({
        signalId,
        status: "VERIFIED",
        kind: "RR_REACHED",
        highestRrReached: highestLevel,
        resultPips: bestEvents[0].resultPips,
        pipConventionId: bestEvents[0].pipConventionId,
        evidenceRefs: Object.freeze(uniqueEvidence(bestEvents)),
        ignoredLaterStopLoss: verified.some((event) => event.kind === "STOP_LOSS_REACHED"),
      });
    }

    const losses = verified.filter((event) =>
      event.kind === "STOP_LOSS_REACHED" && event.resultPips < 0
    );
    if (losses.length > 0) {
      const pips = new Set(losses.map((event) => event.resultPips));
      const conventions = new Set(losses.map((event) => event.pipConventionId));
      if (pips.size !== 1 || conventions.size !== 1) {
        return Object.freeze({ signalId, status: "AMBIGUOUS", reason: "CONFLICTING_STOP_LOSS_EVIDENCE" });
      }
      return Object.freeze({
        signalId,
        status: "VERIFIED",
        kind: "LOSS",
        highestRrReached: null,
        resultPips: losses[0].resultPips,
        pipConventionId: losses[0].pipConventionId,
        evidenceRefs: Object.freeze(uniqueEvidence(losses)),
        ignoredLaterStopLoss: false,
      });
    }

    const invalidTerminal = rows.some((event) =>
      event.status === "VERIFIED" && ["RR_REACHED", "STOP_LOSS_REACHED"].includes(event.kind)
    );
    return Object.freeze({
      signalId,
      status: invalidTerminal ? "AMBIGUOUS" : "UNCLASSIFIED",
      reason: invalidTerminal ? "INVALID_TERMINAL_EVENT_EVIDENCE" : "NO_VERIFIED_TERMINAL_OUTCOME",
    });
  });
}
