import { projectGoldRrPriceLevels } from "./gold-rr-price-projection.mjs";

const XAUUSD_FAMILY = /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i;

function price(value, digits, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError("invalid_" + field);
  }
  return value.toFixed(digits);
}

/**
 * Convert a source Candidate + verified symbol precision into the Persian
 * initial-signal view model. This function does not infer lifecycle status.
 */
export function buildGoldInitialSignalViewModel(source) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new TypeError("invalid_source_candidate");
  }
  if (typeof source.symbol !== "string" || !XAUUSD_FAMILY.test(source.symbol)) {
    throw new TypeError("exact_xauusd_symbol_required");
  }
  if (typeof source.signalId !== "string" || !source.signalId.trim()) {
    throw new TypeError("invalid_signal_id");
  }
  if (source.direction !== "BUY" && source.direction !== "SELL") {
    throw new TypeError("invalid_direction");
  }
  const levels = projectGoldRrPriceLevels({
    direction: source.direction,
    theoreticalEntry: source.theoreticalEntry,
    stopLoss: source.stopLoss,
    risk: source.risk,
    theoreticalTakeProfit: source.theoreticalTakeProfit,
    digits: source.digits,
  });
  return Object.freeze({
    signalId: source.signalId,
    direction: source.direction,
    entry: price(source.theoreticalEntry, source.digits, "theoretical_entry"),
    stopLoss: price(source.stopLoss, source.digits, "stop_loss"),
    ...levels,
    publishedAtTehran: source.publishedAtTehran ?? undefined,
  });
}
