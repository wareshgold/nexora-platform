/**
 * Reply text for a recorded signal result.
 *
 * The owner asked for one text per channel with the same format. The wording
 * is a starting point and may change later without a code contract change,
 * because only this module builds the text.
 *
 * Every item is on its own line with an emoji, so the result reads fast in
 * Telegram. It is plain text so no channel language needs HTML escaping.
 */

export const RESULT_REPLY_DESTINATIONS = Object.freeze([
  Object.freeze({ destinationKey: "PUBLIC_FA", audience: "PUBLIC" }),
  Object.freeze({ destinationKey: "PUBLIC_EN", audience: "PUBLIC" }),
  Object.freeze({ destinationKey: "VIP_FA", audience: "VIP" }),
  Object.freeze({ destinationKey: "VIP_EN", audience: "VIP" }),
]);

const LABELS = Object.freeze({
  fa: Object.freeze({
    header: "⚡️ XAUUSD | نتیجه سیگنال",
    target: "نتیجه",
    riskFree: "ریسک‌فری (بدون ضرر)",
    stopLoss: "حد ضرر",
    pips: "📊 پیپ",
    signal: "🔖 شناسه سیگنال",
  }),
  en: Object.freeze({
    header: "⚡️ XAUUSD | Signal result",
    target: "Result",
    riskFree: "Risk free (no loss)",
    stopLoss: "Stop loss",
    pips: "📊 Pips",
    signal: "🔖 Signal ID",
  }),
});

function signedPips(value) {
  return value > 0 ? "+" + value : String(value);
}

function resultLine(outcome, labels) {
  if (outcome.kind === "RR_REACHED") {
    return "🎯 " + labels.target + ": TP" + outcome.highestRrReached;
  }
  if (outcome.kind === "RISK_FREE") {
    return "🛡️ " + labels.target + ": " + labels.riskFree;
  }
  return "🛑 " + labels.target + ": " + labels.stopLoss;
}

/**
 * Build the reply text for one destination and one recorded result.
 * Both languages share the same four lines and the same order.
 */
export function renderSignalResultReplyText(outcome, destinationKey, options = {}) {
  if (!outcome || typeof outcome !== "object" || Array.isArray(outcome)) {
    throw new TypeError("invalid_result_outcome");
  }
  const locale = String(destinationKey ?? "").endsWith("_EN") ? "en" : "fa";
  const labels = LABELS[locale];
  const signalId = options.signalId ?? outcome.signalId;
  if (typeof signalId !== "string" || signalId.length === 0) throw new TypeError("invalid_signal_id");
  if (typeof outcome.resultPips !== "number" || !Number.isFinite(outcome.resultPips)) {
    throw new TypeError("invalid_result_pips");
  }
  return [
    labels.header,
    resultLine(outcome, labels),
    labels.pips + ": " + signedPips(outcome.resultPips),
    labels.signal + ": " + signalId,
  ].join("\n");
}

/** Ready-to-use `textFor` callback for `reserveResultReplies`. */
export function resultReplyTextFor(outcome, destinationKey) {
  return renderSignalResultReplyText(outcome, destinationKey, { signalId: outcome.signalId });
}
