const XAUUSD_FAMILY = /^XAUUSD(?:$|[._-][A-Za-z0-9][A-Za-z0-9._-]*)$/i;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function requiredText(value, field) {
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}
function decimalParts(value, field) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError("invalid_" + field);
  }
  const raw = String(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(raw);
  if (!match) throw new TypeError("invalid_" + field);
  const fraction = match[3] ?? "";
  const exponent = Number(match[4] ?? 0);
  let coefficient = BigInt((match[1] === "-" ? "-" : "") + match[2] + fraction);
  let scale = fraction.length - exponent;
  if (scale < 0) {
    coefficient *= 10n ** BigInt(-scale);
    scale = 0;
  }
  return { coefficient, scale };
}
function sumDecimalNumbers(values) {
  const parts = values.map((value, index) => decimalParts(value, "gross_profit_" + index));
  const scale = parts.reduce((maximum, part) => Math.max(maximum, part.scale), 0);
  const total = parts.reduce((sum, part) =>
    sum + part.coefficient * (10n ** BigInt(scale - part.scale)), 0n);
  const negative = total < 0n;
  const digits = (negative ? -total : total).toString().padStart(scale + 1, "0");
  if (scale === 0) return (negative ? "-" : "") + digits;
  const whole = digits.slice(0, -scale);
  const fraction = digits.slice(-scale).replace(/0+$/, "");
  return (negative ? "-" : "") + whole + (fraction ? "." + fraction : "");
}
function asInstant(value, field) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) {
    throw new TypeError("invalid_" + field);
  }
  return Date.parse(value);
}

/**
 * Build a conservative gross account-performance report view model from
 * already reconciled, closed XAUUSD positions. It does not infer win/loss,
 * pips, lifecycle outcomes, or any broker execution semantics.
 *
 * All source/time/reconciliation attestations are explicit upstream inputs.
 */
export function buildGoldAccountPerformanceReportViewModel(input) {
  if (!isRecord(input) || !isRecord(input.attestations) ||
      !isRecord(input.account) || !isRecord(input.window) ||
      !Array.isArray(input.positions)) {
    throw new TypeError("invalid_gold_account_report_input");
  }
  const requiredAttestations = [
    "sourceAttestationVerified",
    "historySnapshotComplete",
    "historyTimeBasisVerified",
    "positionReconciliationComplete",
  ];
  for (const field of requiredAttestations) {
    if (input.attestations[field] !== true) {
      throw new Error("gold_account_report_blocked:" + field);
    }
  }
  const currency = requiredText(input.account.currency, "account_currency");
  if (!/^[A-Z]{3}$/.test(currency)) throw new TypeError("invalid_account_currency");
  requiredText(input.account.serverNamespace, "server_namespace");
  if (!/^sha256:[a-f0-9]{64}$/.test(input.account.accountFingerprint ?? "")) {
    throw new TypeError("invalid_account_fingerprint");
  }

  const window = input.window;
  if (!["DAILY", "WEEKLY"].includes(window.kind) ||
      window.timeZone !== "Asia/Tehran" ||
      window.boundary !== "TEHRAN_LOCAL_MIDNIGHT") {
    throw new TypeError("unsupported_gold_report_window");
  }
  const start = asInstant(window.startUtc, "window_start_utc");
  const end = asInstant(window.endUtcExclusive, "window_end_utc_exclusive");
  if (end <= start) throw new TypeError("invalid_gold_report_window_range");
  const startDate = requiredText(window.startLocalDate, "window_start_local_date");
  const endDateExclusive = requiredText(window.endLocalDateExclusive, "window_end_local_date_exclusive");

  const seen = new Set();
  const profits = [];
  for (const [index, position] of input.positions.entries()) {
    if (!isRecord(position) || position.status !== "CLOSED_RECONCILED") {
      throw new Error("gold_account_report_position_not_closed_reconciled:" + index);
    }
    if (!Number.isSafeInteger(position.positionId) || position.positionId <= 0 ||
        seen.has(position.positionId)) {
      throw new Error("gold_account_report_position_identity_invalid:" + index);
    }
    seen.add(position.positionId);
    if (typeof position.symbol !== "string" || !XAUUSD_FAMILY.test(position.symbol)) {
      throw new Error("gold_account_report_non_gold_position:" + index);
    }
    if (position.accountCurrency !== currency || position.financialCurrency !== currency) {
      throw new Error("gold_account_report_currency_mismatch:" + index);
    }
    if (!Number.isSafeInteger(position.closeTimeMsc) ||
        position.closeTimeMsc < start || position.closeTimeMsc >= end) {
      throw new Error("gold_account_report_close_time_outside_window:" + index);
    }
    profits.push(position.grossProfitBeforeCommission);
  }

  const periodLabel = window.kind === "DAILY"
    ? startDate
    : startDate + " – " + endDateExclusive;
  const periodTimeTehran = window.kind === "DAILY"
    ? "Asia/Tehran · full calendar day"
    : "Asia/Tehran · end boundary exclusive";
  return Object.freeze({
    periodLabel,
    periodTimeTehran,
    closedPositions: String(profits.length),
    grossProfitBeforeCommission: sumDecimalNumbers(profits),
    profitCurrency: currency,
  });
}
