function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function uniqueEvidence(events) {
  return [...new Set(events.flatMap((event) => event.evidenceRefs))].sort();
}

/**
 * Source event kinds that record the Runner's trailing system moving the stop
 * loss to the break-even area, followed by a final exit. These names already
 * exist in the repository; no new Runner event is introduced here.
 */
const RISK_FREE_EVENT_KINDS = new Set(["RISK_FREE", 
  "RISK_FREE_REACHED",
  "RISK_FREE_FINAL_EXIT",
  "TRAILING_EXIT",
  "TRAIL_UPDATE",
]);

/**
 * Resolve best outcome independently for each signal ID.
 *
 * This resolver consumes terminal/milestone events already verified by an
 * upstream source resolver. It deliberately ignores interim excursions such
 * as +10 pips and never derives RR touches, fills, pip values, or trade logic.
 *
 * Ranking, best first:
 *   1. the highest verified RR milestone (RR1-RR4);
 *   2. a verified Risk Free observation, which means the trailing system moved
 *      the stop loss to break-even or better;
 *   3. a verified stop loss.
 *
 * A reached RR milestone outranks any later observation. A Risk Free
 * observation outranks a later stop loss. A risk-free observation with negative
 * result pips is not risk free, so it never sets this kind.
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

    const riskFreeEvents = verified.filter((event) =>
      RISK_FREE_EVENT_KINDS.has(event.kind) && event.resultPips >= 0
    );
    if (riskFreeEvents.length > 0) {
      const pips = new Set(riskFreeEvents.map((event) => event.resultPips));
      const conventions = new Set(riskFreeEvents.map((event) => event.pipConventionId));
      if (pips.size !== 1 || conventions.size !== 1) {
        return Object.freeze({ signalId, status: "AMBIGUOUS", reason: "CONFLICTING_RISK_FREE_EVIDENCE" });
      }
      return Object.freeze({
        signalId,
        status: "VERIFIED",
        kind: "RISK_FREE",
        highestRrReached: null,
        resultPips: riskFreeEvents[0].resultPips,
        pipConventionId: riskFreeEvents[0].pipConventionId,
        evidenceRefs: Object.freeze(uniqueEvidence(riskFreeEvents)),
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

    // A risk-free event is valid evidence that simply did not lock a result, so
    // it leaves the signal UNCLASSIFIED rather than AMBIGUOUS.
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
