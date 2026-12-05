/**
 * Pure, side-effect-free gate for the inspected V3.1 pending-limit result.
 *
 * This module does not publish, route, translate, or create trade levels.
 * The caller must separately supply an explicit source-policy approval.
 */

const PRICE_FIELDS = Object.freeze([
  ["entry", "price"],
  ["sl", "sl"],
  ["tp", "tp"],
]);

function denied(reason) {
  return Object.freeze({ eligible: false, reason });
}

function isBrokerTicket(value) {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value > 0;
  }
  return typeof value === "string" && /^[1-9][0-9]*$/.test(value);
}

function finitePositive(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * @param {{entry:number, sl:number, tp:number}} candidate
 * @param {object} result Exact result returned by the V3.1 gateway.
 * @param {{sourcePolicyApproved:boolean}} policy Explicit owner-approved source policy.
 * @returns {{eligible:boolean, reason?:string, initialStatus?:string, orderTicket?:number|string}}
 */
export function evaluateV31PendingOrderPublication(candidate, result, policy = {}) {
  if (policy.sourcePolicyApproved !== true) {
    return denied("SOURCE_POLICY_NOT_APPROVED");
  }
  if (!candidate || !PRICE_FIELDS.every(([field]) => finitePositive(candidate[field]))) {
    return denied("CANDIDATE_LEVELS_INVALID");
  }
  if (!result || result.ok !== true) {
    return denied("GATEWAY_RESULT_NOT_SUCCESSFUL");
  }
  if (result.dry_run !== false) {
    return denied("NOT_A_CONFIRMED_NON_DRY_RUN_RESULT");
  }
  if (result.order_mode !== "PENDING_LIMIT_RESEARCH") {
    return denied("UNSUPPORTED_ORDER_MODE");
  }
  if (!isBrokerTicket(result.order)) {
    return denied("BROKER_ORDER_TICKET_MISSING");
  }

  const verification = result.verification;
  if (!verification || verification.verified !== true) {
    return denied("BROKER_LEVEL_VERIFICATION_FAILED");
  }
  if (!verification.checks || !["price", "sl", "tp"].every(
    (field) => verification.checks[field] === true
  )) {
    return denied("BROKER_LEVEL_CHECKS_INCOMPLETE");
  }

  const expected = verification.expected;
  const observed = verification.observed;
  const tolerance = verification.tolerance;
  if (!expected || !observed || typeof tolerance !== "number" ||
      !Number.isFinite(tolerance) || tolerance < 0) {
    return denied("BROKER_VERIFICATION_PAYLOAD_INVALID");
  }

  for (const [candidateField, gatewayField] of PRICE_FIELDS) {
    const sourceValue = candidate[candidateField];
    if (typeof expected[gatewayField] !== "number" ||
        expected[gatewayField] !== sourceValue) {
      return denied("VERIFIED_LEVELS_DO_NOT_MATCH_SOURCE_CANDIDATE");
    }
    if (typeof observed[gatewayField] !== "number" ||
        !Number.isFinite(observed[gatewayField]) ||
        Math.abs(observed[gatewayField] - sourceValue) > tolerance) {
      return denied("BROKER_OBSERVED_LEVEL_OUTSIDE_VERIFICATION_TOLERANCE");
    }
  }

  return Object.freeze({
    eligible: true,
    initialStatus: "ENTRY_PENDING",
    orderTicket: result.order,
  });
}
