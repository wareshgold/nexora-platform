import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPersianGoldInitialSignal, renderPersianGoldLifecycleUpdate,
  renderPersianGoldDailyPublicReport, renderPersianGoldDailyVipReport,
  renderPersianGoldWeeklyPublicReport, renderPersianGoldWeeklyVipReport,
} from "../../src/reporting/persian-gold-message-renderer.mjs";

const signal = {
  signalId: "NX-GOLD-0001", direction: "SELL", entry: "3000.00", stopLoss: "3010.00",
  rr1: "2990.00", rr2: "2980.00", rr3: "2970.00", rr4: "2960.00",
  publishedAtTehran: "12:30",
};
test("initial signal uses gold emoji, red down SELL marker, all source RR prices, and no account type", () => {
  const result = renderPersianGoldInitialSignal(signal);
  assert.equal(result.parseMode, "HTML");
  assert.match(result.text, /🪙 XAUUSD · طلا/);
  assert.match(result.text, /🔻 <b>SELL \| فروش<\/b>/);
  for (const price of signal.rr1 ? [signal.rr1, signal.rr2, signal.rr3, signal.rr4] : []) assert.ok(result.text.includes(price));
  assert.match(result.text, /رعایت مدیریت سرمایه الزامی است/);
  assert.doesNotMatch(result.text, /نوع حساب|Demo|Research|وعده سود|توصیه تضمینی/);
});
test("BUY direction has an upward marker and source strings are not rounded", () => {
  const result = renderPersianGoldInitialSignal({ ...signal, direction: "BUY", entry: "3000.005" });
  assert.match(result.text, /🔺 <b>BUY \| خرید<\/b>/);
  assert.ok(result.text.includes("3000.005"));
});
test("HTML special characters in dynamic values are escaped", () => {
  const result = renderPersianGoldInitialSignal({ ...signal, signalId: "NX<&>1" });
  assert.ok(result.text.includes("NX&lt;&amp;&gt;1"));
  assert.ok(!result.text.includes("NX<&>1"));
});
test("missing RR value fails closed rather than inventing a target", () => {
  assert.throws(() => renderPersianGoldInitialSignal({ ...signal, rr3: null }), /invalid_rr3/);
});
test("TP1 update is rendered in Persian with verified pips input", () => {
  const result = renderPersianGoldLifecycleUpdate({ signalId: signal.signalId, direction: "SELL", eventType: "TP1_REACHED", resultPips: "+100" });
  assert.match(result.text, /هدف اول محقق شد/);
  assert.match(result.text, /\+100 پیپ/);
  assert.doesNotMatch(result.text, /TP1 REACHED|badge/i);
});
test("risk-free update includes both status and final result, never says trailing", () => {
  const result = renderPersianGoldLifecycleUpdate({ signalId: signal.signalId, direction: "SELL", eventType: "RISK_FREE_FINAL_EXIT", resultPips: "+65" });
  assert.match(result.text, /خروج نهایی پس از فعال‌شدن Risk Free/);
  assert.match(result.text, /\+65 پیپ/);
  assert.doesNotMatch(result.text, /Trailing|TRAILING EXIT/);
});
test("stop-loss update is distinct and includes final result", () => {
  const result = renderPersianGoldLifecycleUpdate({ signalId: signal.signalId, direction: "BUY", eventType: "STOP_LOSS_HIT", resultPips: "-100" });
  assert.match(result.text, /حد ضرر فعال شد/);
  assert.match(result.text, /-100 پیپ/);
});
test("unsupported lifecycle state cannot be rendered", () => {
  assert.throws(() => renderPersianGoldLifecycleUpdate({ signalId: signal.signalId, direction: "BUY", eventType: "TRAILING_EXIT", resultPips: "+10" }), /unsupported_lifecycle_event_type/);
});
const report = {
  periodLabel: "۷ دسامبر ۲۰۲۶", periodTimeTehran: "۰۰:۰۰ تا ۲۴:۰۰ تهران",
  closedPositions: "5", winningPositions: "3", losingPositions: "2", winRate: "60٪",
  totalPips: "+240", grossProfitBeforeCommission: "240.00", profitCurrency: "USD",
  hypotheticalUsdAt001Lot: "24.00", funLine: "امروز طلا هم ریتم خودش را داشت!",
};
test("daily public report is hybrid but does not expose per-position details", () => {
  const result = renderPersianGoldDailyPublicReport(report);
  assert.match(result.text, /معاملات بسته‌شده/);
  assert.match(result.text, /معاملات مثبت/);
  assert.match(result.text, /معادل فرضی حجم 0.01 لات/);
  assert.match(result.text, /امروز طلا/);
  assert.doesNotMatch(result.text, /جزئیات معاملات|NX-GOLD-0001/);
});
test("VIP report includes safe per-position details while public report does not", () => {
  const input = { ...report, positions: [{ signalId: "NX-01", direction: "BUY", result: "+100 پیپ" }] };
  assert.match(renderPersianGoldDailyVipReport(input).text, /NX-01/);
  assert.doesNotMatch(renderPersianGoldDailyPublicReport(input).text, /NX-01/);
});
test("weekly VIP includes only supplied daily breakdown and never calculates it", () => {
  const result = renderPersianGoldWeeklyVipReport({ ...report, dailyBreakdown: [
    { day: "دوشنبه", result: "+100 پیپ" }, { day: "سه‌شنبه", result: "-20 پیپ" },
  ] });
  assert.match(result.text, /دوشنبه/);
  assert.match(result.text, /سه‌شنبه/);
});
test("weekly public report renders the same supplied headline values", () => {
  const result = renderPersianGoldWeeklyPublicReport(report);
  assert.match(result.text, /\+240/);
  assert.match(result.text, /240.00 USD/);
});
test("reports suppress absent pip and hypothetical USD values instead of inventing them", () => {
  const result = renderPersianGoldDailyPublicReport({ periodLabel: "امروز", closedPositions: "0" });
  assert.doesNotMatch(result.text, /پیپ|\$|0.01 لات/);
});
test("renderer rejects oversized Telegram messages", () => {
  assert.throws(() => renderPersianGoldDailyVipReport({
    periodLabel: "امروز", closedPositions: "1",
    positions: Array.from({ length: 100 }, (_, i) => ({ signalId: "X".repeat(70) + i, direction: "BUY", result: "+1" })),
  }), /telegram_message_too_long/);
});
test("renderer performs no calculation: provided values are preserved verbatim", () => {
  const result = renderPersianGoldInitialSignal({ ...signal, rr1: "2990.12345" });
  assert.ok(result.text.includes("2990.12345"));
});
