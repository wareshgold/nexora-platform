const PUBLIC_PROFIT_MIN_PIPS_EXCLUSIVE = 30;
const PUBLIC_LOSS_MAX_PIPS_EXCLUSIVE = 40;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function rejected(reason, extra = {}, signalId = null) {
  const hasIdentity = typeof signalId === "string" && signalId.trim().length > 0;
  return Object.freeze({
    signalId: hasIdentity ? signalId : null,
    vip: Object.freeze({ eligible: hasIdentity, reason: hasIdentity ? "VIP_ALL_SIGNALS" : "SIGNAL_ID_REQUIRED" }),
    publicIndividual: Object.freeze({ eligible: false, reason }),
    publicDailyReport: Object.freeze({ include: hasIdentity, reason: hasIdentity ? "ALL_RESULTS_RETAINED" : "SIGNAL_ID_REQUIRED" }),
    quarantine: true,
    ...extra,
  });
}

/**
 * Apply the owner-confirmed channel selection policy to an already-resolved
 * signal outcome. This function is a filter only: it does not derive BUY/SELL,
 * detect RR touches, calculate pips, infer fills, or classify source events.
 *
 * The caller must supply a VERIFIED outcome from a separately approved
 * source/evidence resolver. VIP and daily reporting retain every valid signal;
 * public individual-result selection uses strict, exclusive pip thresholds.
 */
export function evaluateSignalPublicationFilter(signal) {
  if (!isRecord(signal) || typeof signal.signalId !== "string" || !signal.signalId.trim()) {
    return rejected("SIGNAL_ID_MISSING_OR_INVALID");
  }

  const outcome = signal.verifiedOutcome;
  if (!isRecord(outcome) || outcome.status !== "VERIFIED") {
    return rejected("OUTCOME_NOT_VERIFIED", {
      quarantine: outcome?.status === "CONTRADICTORY" || outcome?.status === "AMBIGUOUS",
    }, signal.signalId);
  }

  if (!Array.isArray(outcome.evidenceRefs) || outcome.evidenceRefs.length === 0 ||
      outcome.evidenceRefs.some((item) => typeof item !== "string" || !item.trim())) {
    return rejected("VERIFIED_OUTCOME_REQUIRES_EVIDENCE_REFS", {}, signal.signalId);
  }
  if (typeof outcome.pipConventionId !== "string" || !outcome.pipConventionId.trim()) {
    return rejected("PIP_CONVENTION_NOT_IDENTIFIED", {}, signal.signalId);
  }
  if (typeof outcome.resultPips !== "number" || !Number.isFinite(outcome.resultPips)) {
    return rejected("VERIFIED_PIP_RESULT_MISSING", {}, signal.signalId);
  }

  if (outcome.kind === "RR_REACHED") {
    if (!Number.isInteger(outcome.highestRrReached) ||
        outcome.highestRrReached < 1 || outcome.highestRrReached > 4) {
      return rejected("RR_LEVEL_OUT_OF_RANGE", {}, signal.signalId);
    }
    if (outcome.resultPips <= 0) return rejected("RR_OUTCOME_MUST_HAVE_POSITIVE_PIPS", {}, signal.signalId);
  } else if (outcome.kind === "LOSS") {
    if (outcome.resultPips >= 0) return rejected("LOSS_OUTCOME_MUST_BE_NEGATIVE", {}, signal.signalId);
    if (outcome.highestRrReached != null && outcome.highestRrReached > 0) {
      return rejected("LOSS_CONFLICTS_WITH_RECORDED_RR_REACH", {}, signal.signalId);
    }
  } else {
    return rejected("UNSUPPORTED_VERIFIED_OUTCOME_KIND", {}, signal.signalId);
  }

  const publicEligible = outcome.kind === "RR_REACHED"
    ? outcome.resultPips > PUBLIC_PROFIT_MIN_PIPS_EXCLUSIVE
    : Math.abs(outcome.resultPips) < PUBLIC_LOSS_MAX_PIPS_EXCLUSIVE;

  const publicReason = publicEligible
    ? outcome.kind === "RR_REACHED" ? "VERIFIED_PROFIT_ABOVE_30_PIPS" : "VERIFIED_LOSS_BELOW_40_PIPS"
    : outcome.kind === "RR_REACHED" ? "PROFIT_NOT_ABOVE_30_PIPS" : "LOSS_NOT_BELOW_40_PIPS";

  return Object.freeze({
    signalId: signal.signalId,
    vip: Object.freeze({ eligible: true, reason: "VIP_ALL_SIGNALS" }),
    publicIndividual: Object.freeze({ eligible: publicEligible, reason: publicReason }),
    publicDailyReport: Object.freeze({ include: true, reason: "ALL_RESULTS_RETAINED" }),
    quarantine: false,
    outcome: Object.freeze({
      postRrStopLossObservationIgnored: outcome.kind === "RR_REACHED" &&
        (outcome.ignoredLaterStopLoss === true || outcome.stopLossAfterRrReached === true),
      kind: outcome.kind,
      highestRrReached: outcome.kind === "RR_REACHED" ? outcome.highestRrReached : null,
      resultPips: outcome.resultPips,
      pipConventionId: outcome.pipConventionId,
      evidenceRefs: Object.freeze([...outcome.evidenceRefs]),
    }),
  });
}
