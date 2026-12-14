/**
 * Owner-confirmed XAUUSD pip rule: 10 points is 1 pip.
 *
 * One point is 0.01 USD of gold price, so one pip is 0.10 USD. A move from
 * 3000.00 to 3001.00 is 1.00 USD, which is 10 pips.
 *
 * The functions only convert two prices into pips. They do not decide a
 * result, a direction, or a target.
 */

export const XAUUSD_PIP_SIZE = 0.1;
export const XAUUSD_PIP_CONVENTION_ID = "XAUUSD_PIP_0_1";

function positivePrice(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}

/**
 * Pips from the entry to a later price. A BUY counts a higher price as profit,
 * a SELL counts a lower price as profit.
 */
export function pipsBetweenPrices(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("invalid_pip_input");
  }
  const entry = positivePrice(input.entry, "entry_price");
  const price = positivePrice(input.price, "price");
  if (input.direction !== "BUY" && input.direction !== "SELL") {
    throw new TypeError("invalid_direction");
  }
  const difference = input.direction === "BUY" ? price - entry : entry - price;
  return Math.round((difference / XAUUSD_PIP_SIZE) * 100) / 100;
}
