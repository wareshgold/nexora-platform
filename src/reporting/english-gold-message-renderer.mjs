/**
 * English counterpart to the Persian XAUUSD Telegram presentation renderer.
 *
 * Presentation only: it preserves supplied values and does not calculate RR,
 * pips, P/L, win rates, lifecycle outcomes, or send/enqueue Telegram messages.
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
  if (value === "BUY") return "🔺 <b>BUY</b>";
  if (value === "SELL") return "🔻 <b>SELL</b>";
  throw new TypeError("invalid_direction");
}
function identity(input) {
  return "<b>🪙 XAUUSD · GOLD</b>\n\n" + direction(input.direction);
}
function finish(lines) {
  const output = lines.filter((item) => item !== null && item !== undefined && item !== "").join("\n");
  if (output.length > MAX_TELEGRAM_TEXT_LENGTH) throw new RangeError("telegram_message_too_long");
  return Object.freeze({ text: output, parseMode: "HTML" });
}
function separator() { return "━━━━━━━━━━━━━━━━━━"; }
function commonFooter() {
  return ["⚠️ <b>Risk management is mandatory.</b>", "", "<b>NEXORA</b>",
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
export function renderEnglishGoldInitialSignal(input) {
  required(input, ["signalId", "direction", "entry", "stopLoss", "rr1", "rr2", "rr3", "rr4"]);
  optional(input, ["publishedAtTehran"]);
  return finish([
    "🟡 <b>NEXORA | GOLD SIGNAL</b>", separator(), identity(input), "",
    line("📍 Entry", input.entry),
    line("🛑 Stop Loss", input.stopLoss),
    line("🎯 RR1", input.rr1), line("🎯 RR2", input.rr2),
    line("🎯 RR3", input.rr3), line("🏁 RR4", input.rr4),
    separator(), line("Signal ID", input.signalId),
    input.publishedAtTehran ? line("🕒 Published | Tehran", input.publishedAtTehran) : null,
    "", ...commonFooter(),
  ]);
}

/** The event type and result are supplied by an upstream approved classifier. */
export function renderEnglishGoldLifecycleUpdate(input) {
  required(input, ["signalId", "direction", "eventType", "resultPips"]);
  optional(input, ["exitPrice", "eventTimeTehran"]);
  const headings = {
    TP1_REACHED: { title: "🟢 <b>NEXORA | TRADE UPDATE</b>", status: "🎯 <b>Target 1 reached</b>", detail: "The first target was recorded by a confirmed source event." },
    RISK_FREE_FINAL_EXIT: { title: "🟡 <b>NEXORA | TRADE UPDATE</b>", status: "🛡️ <b>Final exit after Risk Free activation</b>", detail: "The position was closed after the recorded risk-free state." },
    STOP_LOSS_HIT: { title: "🔴 <b>NEXORA | TRADE UPDATE</b>", status: "🛑 <b>Stop Loss hit</b>", detail: "The position was closed with a confirmed stop-loss event." },
  };
  const selected = headings[input.eventType];
  if (!selected) throw new TypeError("unsupported_lifecycle_event_type");
  return finish([
    selected.title, separator(), identity(input), "", selected.status, selected.detail,
    line("Final result", input.resultPips + " pips"),
    input.exitPrice ? line("Exit price", input.exitPrice) : null,
    line("Signal ID", input.signalId),
    input.eventTimeTehran ? line("Recorded | Tehran", input.eventTimeTehran) : null,
    separator(), "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}

function reportHeader(title, input) {
  return [title, "<b>🪙 XAUUSD · GOLD</b>", line("📅 Period", text(input.periodLabel, "periodLabel")),
    input.periodTimeTehran ? line("⏱ Time", text(input.periodTimeTehran, "periodTimeTehran")) : null, separator()];
}
function reportMetrics(input, { vip }) {
  const metrics = [
    line("Closed positions", text(input.closedPositions, "closedPositions")),
    line("🟢 Winning positions", text(input.winningPositions, "winningPositions", { optional: true })),
    line("🔴 Losing positions", text(input.losingPositions, "losingPositions", { optional: true })),
    line("Win rate", text(input.winRate, "winRate", { optional: true })),
    line("Total pips", text(input.totalPips, "totalPips", { optional: true })),
    line(input.grossProfitBasis === "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES" ? "Gross trade profit (DEAL_PROFIT only)" : "Gross profit before commission", input.grossProfitBeforeCommission == null ? null :
      text(input.grossProfitBeforeCommission, "grossProfitBeforeCommission") + (input.profitCurrency ? " " + html(text(input.profitCurrency, "profitCurrency")) : "")),
    line("Hypothetical 0.01-lot equivalent", input.hypotheticalUsdAt001Lot == null ? null :
      "$" + html(text(input.hypotheticalUsdAt001Lot, "hypotheticalUsdAt001Lot"))),
  ];
  if (vip && Array.isArray(input.positions)) {
    metrics.push(separator(), "<b>Position details</b>");
    for (const position of input.positions) {
      if (!position || typeof position !== "object") throw new TypeError("invalid_position_row");
      const row = [
        "<b>" + html(text(position.signalId, "position.signalId")) + "</b>",
        text(position.direction, "position.direction") === "BUY" ? "🔺 BUY" :
          text(position.direction, "position.direction") === "SELL" ? "🔻 SELL" : (() => { throw new TypeError("invalid_position_direction"); })(),
        text(position.result, "position.result"),
      ];
      metrics.push(row.join(" | "));
    }
  }
  return metrics.filter((item) => item !== null);
}
function marketNote(input) {
  return input.funLine == null ? null : "✨ <b>Market note</b>\n" + html(text(input.funLine, "funLine"));
}
function reportDisclaimer(input) {
  const parts = [];
  if (input.hypotheticalUsdAt001Lot != null) parts.push("The USD equivalent is hypothetical, based on 0.01 lot, and is not the actual profit of every client account.");
  if (input.grossProfitBeforeCommission != null && input.grossProfitBasis === "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES") parts.push("This value uses the MT5 DEAL_PROFIT field only and excludes commission, swap, and fees.");
  else if (input.grossProfitBeforeCommission != null) parts.push("Gross profit is reported before commission.");
  return parts.length ? "⚠️ " + html(parts.join(" ")) : null;
}
export function renderEnglishGoldDailyPublicReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    ...reportHeader("📊 <b>NEXORA | DAILY GOLD REPORT</b>", input),
    "<b>Today's performance summary</b>", ...reportMetrics(input, { vip: false }),
    separator(), marketNote(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderEnglishGoldDailyVipReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    "📊 <b>NEXORA | DAILY PERFORMANCE REPORT</b>", ...reportHeader("", input).slice(1),
    "<b>Performance and trade results</b>", ...reportMetrics(input, { vip: true }),
    separator(), marketNote(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderEnglishGoldWeeklyPublicReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  return finish([
    "🏆 <b>NEXORA | WEEKLY GOLD REPORT</b>", ...reportHeader("", input).slice(1),
    "<b>Weekly performance summary</b>", ...reportMetrics(input, { vip: false }),
    separator(), marketNote(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
export function renderEnglishGoldWeeklyVipReport(input) {
  required(input, ["periodLabel", "closedPositions"]);
  const daily = Array.isArray(input.dailyBreakdown) ? input.dailyBreakdown : [];
  const dayLines = daily.map((day) => {
    if (!day || typeof day !== "object") throw new TypeError("invalid_daily_breakdown_row");
    return html(text(day.day, "dailyBreakdown.day")) + ": <b>" +
      html(text(day.result, "dailyBreakdown.result")) + "</b>";
  });
  return finish([
    "🏆 <b>NEXORA | WEEKLY PERFORMANCE REPORT</b>", ...reportHeader("", input).slice(1),
    "<b>Performance and trade results</b>", ...reportMetrics(input, { vip: true }),
    dayLines.length ? separator() : null,
    dayLines.length ? "<b>Daily breakdown</b>" : null, ...dayLines,
    separator(), marketNote(input), reportDisclaimer(input),
    "<b>NEXORA</b>", "<i>Precision. Intelligence. Infrastructure.</i>",
  ]);
}
