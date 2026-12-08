/**
 * Persian-first Telegram HTML presentation for approved XAUUSD reporting view models.
 *
 * This module is a renderer only. It does not calculate RR levels, pips, P/L,
 * win rates, signal outcomes, or report aggregates, and it does not send messages.
 */
const MAX_TELEGRAM_TEXT_LENGTH = 4096;

function text(value, field, { optional = false } = {}) {
  if (optional && (value === null || value === undefined || value === "")) return null;
  if (typeof value !== "string" || value.trim() !== value || value.length === 0) {
    throw new TypeError("invalid_" + field);
  }
  return value;
}
function html(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function line(label, value) { return value == null ? null : label + ": <b>" + html(value) + "</b>"; }
function direction(value) {
  if (value === "BUY") return "🔺 <b>BUY | خرید</b>";
  if (value === "SELL") return "🔻 <b>SELL | فروش</b>";
  throw new TypeError("invalid_direction");
}
function identity(input) {
  return "<b>🪙 XAUUSD · طلا</b>\n\n" + direction(input.direction);
}
function finish(lines) {
  const output = lines.filter((item) => item !== null && item !== undefined && item !== "").join("\n");
  if (output.length > MAX_TELEGRAM_TEXT_LENGTH) throw new RangeError("telegram_message_too_long");
  return Object.freeze({ text: output, parseMode: "HTML" });
}
function separator() { return "━━━━━━━━━━━━━━━━━━"; }
function commonFooter() {
  return ["⚠️ <b>رعایت مدیریت سرمایه الزامی است.</b>", "", "<b>NEXORA</b>",
    "<i>Precision. Intelligence. Infrastructure.</i>"];
}
function required(input, keys) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new TypeError("invalid_view_model");
  for (const key of keys) text(input[key], key);
}
function optional(input, keys) {
  for (const key of keys) if (input[key] != null && input[key] !== "") text(input[key], key);
}

/** Render only source-provided prices; RR levels are never calculated here. */
export function renderPersianGoldInitialSignal(input) {
  required(input, ["signalId", "direction", "entry", "stopLoss", "rr1", "rr2", "rr3", "rr4"]);
  optional(input, ["publishedAtTehran"]);
  return finish([
    "🟡 <b>NEXORA | سیگنال طلا</b>", separator(), identity(input), "",
    line("📍 نقطه ورود", input.entry),
    line("🛑 حد ضرر", input.stopLoss),
    line("🎯 RR1", input.rr1), line("🎯 RR2", input.rr2),
    line("🎯 RR3", input.rr3), line("🏁 RR4", input.rr4),
    separator(), line("شناسه سیگنال", input.signalId),
    input.publishedAtTehran ? line("🕒 زمان انتشار | تهران", input.publishedAtTehran) : null,
    "", ...commonFooter(),
  ]);
}

/** The event type is supplied by an upstream approved lifecycle classifier. */
export function renderPersianGoldLifecycleUpdate(input) {
  required(input, ["signalId", "direction", "eventType", "resultPips"]);
  optional(input, ["exitPrice", "eventTimeTehran"]);
  const headings = {
    TP1_REACHED: { title: "🟢 <b>NEXORA | به‌روزرسانی معامله</b>", status: "🎯 <b>هدف اول محقق شد</b>" },
    RISK_FREE_FINAL_EXIT: { title: "🟡 <b>NEXORA | به‌روزرسانی معامله</b>", status: "🛡️ <b>خروج نهایی پس از فعال‌شدن Risk Free</b>" },
    STOP_LOSS_HIT: { title: "🔴 <b>NEXORA | به‌روزرسانی معامله</b>", status: "🛑 <b>حد ضرر فعال شد</b>" },
  };
  const selected = headings[input.eventType];
  if (!selected) throw new TypeError("unsupported_lifecycle_event_type");
  const explanation = input.eventType === "TP1_REACHED" ? "هدف اول طبق رویداد تأییدشده ثبت شد."
    : input.eventType === "RISK_FREE_FINAL_EXIT"
      ? "معامله پس از ثبت وضعیت بدون ریسک، با خروج نهایی بسته شد."
      : "معامله با برخورد تأییدشده به حد ضرر بسته شد.";
  return finish([
    selected.title, separator(), identity(input), "", selected.status, explanation,
    line("نتیجه نهایی", input.resultPips + " پیپ"),
    input.exitPrice ? line("قیمت خروج", input.exitPrice) : null,
    line("شناسه سیگنال", input.signalId),
    input.eventTimeTehran ? line("زمان ثبت | تهران", input.eventTimeTehran) : null,
    separator(), "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}

function reportHeader(title, input) {
  return [title, "<b>🪙 XAUUSD · طلا</b>", line("📅 دوره", text(input.periodLabel, "periodLabel")),
    input.periodTimeTehran ? line("⏱ زمان", text(input.periodTimeTehran, "periodTimeTehran")) : null, separator()];
}
function reportMetrics(input, { vip }) {
  const metrics = [
    line("معاملات بسته‌شده", text(input.closedPositions, "closedPositions")),
    line("🟢 معاملات مثبت", text(input.winningPositions, "winningPositions", { optional: true })),
    line("🔴 معاملات منفی", text(input.losingPositions, "losingPositions", { optional: true })),
    line("نرخ موفقیت", text(input.winRate, "winRate", { optional: true })),
    line("مجموع پیپ", text(input.totalPips, "totalPips", { optional: true })),
    line(input.grossProfitBasis === "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES" ? "سود معاملات (فقط فیلد DEAL_PROFIT)" : "سود ناخالص پیش از کمیسیون", input.grossProfitBeforeCommission == null ? null :
      text(input.grossProfitBeforeCommission, "grossProfitBeforeCommission") + (input.profitCurrency ? " " + html(text(input.profitCurrency, "profitCurrency")) : "")),
    line("معادل فرضی حجم 0.01 لات", input.hypotheticalUsdAt001Lot == null ? null :
      "$" + html(text(input.hypotheticalUsdAt001Lot, "hypotheticalUsdAt001Lot"))),
  ];
  if (vip && Array.isArray(input.positions)) {
    metrics.push(separator(), "<b>جزئیات معاملات</b>");
    for (const position of input.positions) {
      if (!position || typeof position !== "object") throw new TypeError("invalid_position_row");
      const row = [
        "<b>" + html(text(position.signalId, "position.signalId")) + "</b>",
        text(position.direction, "position.direction") === "BUY" ? "🔺 خرید" :
          text(position.direction, "position.direction") === "SELL" ? "🔻 فروش" : (() => { throw new TypeError("invalid_position_direction"); })(),
        text(position.result, "position.result"),
      ];
      metrics.push(row.join(" | "));
    }
  }
  return metrics.filter((item) => item !== null);
}
function funLine(input) {
  return input.funLine == null ? null : "✨ <b>نگاهی به عملکرد</b>\n" + html(text(input.funLine, "funLine"));
}
function reportDisclaimer(input) {
  const parts = [];
  if (input.hypotheticalUsdAt001Lot != null) parts.push("معادل دلاری، فرضی و بر مبنای حجم 0.01 لات است؛ سود واقعی حساب مشتریان نیست.");
  if (input.grossProfitBeforeCommission != null && input.grossProfitBasis === "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES") parts.push("این مقدار فقط از فیلد DEAL_PROFIT متاتریدر محاسبه شده و کمیسیون، سواپ و کارمزد را شامل نمی‌شود.");
  else if (input.grossProfitBeforeCommission != null) parts.push("سود ناخالص پیش از کسر کمیسیون گزارش شده است.");
  return parts.length ? "⚠️ " + html(parts.join(" ")) : null;
}
export function renderPersianGoldDailyPublicReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    ...reportHeader("📊 <b>NEXORA | گزارش روزانه طلا</b>", input),
    "<b>خلاصه عملکرد امروز</b>", ...reportMetrics(input, { vip: false }),
    separator(), funLine(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderPersianGoldDailyVipReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    "📊 <b>NEXORA | گزارش عملکرد روزانه</b>", ...reportHeader("", input).slice(1),
    "<b>آمار و نتیجه معاملات</b>", ...reportMetrics(input, { vip: true }),
    separator(), funLine(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderPersianGoldWeeklyPublicReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    "🏆 <b>NEXORA | گزارش هفتگی طلا</b>", ...reportHeader("", input).slice(1),
    "<b>خلاصه عملکرد هفته</b>", ...reportMetrics(input, { vip: false }),
    separator(), funLine(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderPersianGoldWeeklyVipReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  const daily = Array.isArray(input.dailyBreakdown) ? input.dailyBreakdown : [];
  const dayLines = daily.map((day) => {
    if (!day || typeof day !== "object") throw new TypeError("invalid_daily_breakdown_row");
    return html(text(day.day, "dailyBreakdown.day")) + ": <b>" +
      html(text(day.result, "dailyBreakdown.result")) + "</b>";
  });
  return finish([
    "🏆 <b>NEXORA | گزارش عملکرد هفتگی</b>", ...reportHeader("", input).slice(1),
    "<b>آمار و نتیجه معاملات</b>", ...reportMetrics(input, { vip: true }),
    dayLines.length ? separator() : null,
    dayLines.length ? "<b>عملکرد روزانه</b>" : null, ...dayLines,
    separator(), funLine(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
