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
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) {
    throw new TypeError("invalid_" + field);
  }
  const timestamp = Date.parse(value);
  const fraction = /\.(\d{1,3})Z$/.exec(value);
  const expectedIso = fraction
    ? value.replace(/\.(\d{1,3})Z$/, "." + fraction[1].padEnd(3, "0") + "Z")
    : value.replace(/Z$/, ".000Z");
  if (new Date(timestamp).toISOString() !== expectedIso) {
    throw new TypeError("invalid_" + field);
  }
  return timestamp;
}
function localDate(value, field) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value + "T00:00:00Z")) ||
      new Date(value + "T00:00:00Z").toISOString().slice(0, 10) !== value) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}
function previousLocalDate(value) {
  const date = new Date(value + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function verifyTehranMidnight(timestamp, expectedDate, field) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Tehran",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter((part) => part.type !== "literal")
    .map((part) => [part.type, part.value]));
  const actualDate = values.year + "-" + values.month + "-" + values.day;
  if (actualDate !== expectedDate || values.hour !== "00" ||
      values.minute !== "00" || values.second !== "00") {
    throw new TypeError("invalid_" + field);
  }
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
  const startDate = localDate(window.startLocalDate, "window_start_local_date");
  const endDateExclusive = localDate(window.endLocalDateExclusive, "window_end_local_date_exclusive");
  const localStart = Date.parse(startDate + "T00:00:00Z");
  const localEnd = Date.parse(endDateExclusive + "T00:00:00Z");
  const expectedCalendarDays = window.kind === "DAILY" ? 1 : 5;
  if (localEnd - localStart !== expectedCalendarDays * 86_400_000) {
    throw new TypeError("invalid_gold_report_local_date_range");
  }
  if (window.kind === "WEEKLY" &&
      (new Date(localStart).getUTCDay() !== 1 || new Date(localEnd).getUTCDay() !== 6)) {
    throw new TypeError("invalid_gold_report_weekday_boundaries");
  }
  verifyTehranMidnight(start, startDate, "window_start_tehran_boundary");
  verifyTehranMidnight(end, endDateExclusive, "window_end_tehran_boundary");

  const seen = new Set();
  const profits = [];
  for (const [index, position] of input.positions.entries()) {
    if (!isRecord(position) || position.status !== "CLOSED_RECONCILED" ||
        position.positionCompletion !== "CLOSED_BY_IN_OUT_VOLUME_MATCH" ||
        position.outcomeClassification !== "UNCLASSIFIED") {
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
    : startDate + " – " + previousLocalDate(endDateExclusive);
  const periodTimeTehran = window.kind === "DAILY"
    ? "Asia/Tehran · full calendar day"
    : "Asia/Tehran · end boundary exclusive";
  return Object.freeze({
    periodLabel,
    periodTimeTehran,
    closedPositions: String(profits.length),
    grossProfitBeforeCommission: sumDecimalNumbers(profits),
    grossProfitBasis: "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES",
    profitCurrency: currency,
  });
}
