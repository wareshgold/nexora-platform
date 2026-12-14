/**
 * Source-aligned display projection for the owner's RR1–RR4 XAUUSD price labels.
 *
 * Upstream V3.1 source stores Entry, SL, Risk and a single TP (configured at 4R).
 * RR1–RR3 are display projections from the owner-confirmed R-level convention;
 * RR4 is the original source TP. These projections are NOT partial broker orders,
 * fills, or evidence that any intermediate level was reached.
 */
const RR4_MULTIPLE = 4;

function finitePositive(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}

function toleranceForDigits(digits) {
  if (!Number.isInteger(digits) || digits < 0 || digits > 8) {
    throw new TypeError("invalid_digits");
  }
  return Math.max(1e-9, 0.5 * (10 ** -digits));
}

function closeEnough(actual, expected, tolerance) {
  return Math.abs(actual - expected) <= tolerance;
}

/**
 * @param {{
 *   direction: "BUY"|"SELL",
 *   theoreticalEntry: number,
 *   stopLoss: number,
 *   risk: number,
 *   theoreticalTakeProfit: number,
 *   digits: number
 * }} source Candidate fields and broker display precision from the source adapter.
 * @returns {Readonly<{rr1:string,rr2:string,rr3:string,rr4:string}>}
 */
export function projectGoldRrPriceLevels(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new TypeError("invalid_source_candidate");
  }
  const entry = finitePositive(source.theoreticalEntry, "theoretical_entry");
  const stopLoss = finitePositive(source.stopLoss, "stop_loss");
  const risk = finitePositive(source.risk, "risk");
  const takeProfit = finitePositive(source.theoreticalTakeProfit, "theoretical_take_profit");
  if (source.direction !== "BUY" && source.direction !== "SELL") {
    throw new TypeError("invalid_direction");
  }
  const tolerance = toleranceForDigits(source.digits);
  const observedRisk = Math.abs(entry - stopLoss);
  if (!closeEnough(risk, observedRisk, tolerance)) {
    throw new RangeError("source_risk_does_not_match_entry_stop_loss");
  }

  const sign = source.direction === "BUY" ? 1 : -1;
  const expectedRr4 = entry + sign * RR4_MULTIPLE * risk;
  if (!closeEnough(takeProfit, expectedRr4, tolerance)) {
    throw new RangeError("source_take_profit_does_not_match_rr4");
  }

  const format = (price) => price.toFixed(source.digits);
  return Object.freeze({
    rr1: format(entry + sign * risk),
    rr2: format(entry + sign * 2 * risk),
    rr3: format(entry + sign * 3 * risk),
    // Preserve the actual source TP for RR4 rather than replacing it with a recomputation.
    rr4: format(takeProfit),
  });
}
