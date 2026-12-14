import test from "node:test";
import assert from "node:assert/strict";
import {
  renderEnglishGoldInitialSignal, renderEnglishGoldLifecycleUpdate,
  renderEnglishGoldDailyPublicReport, renderEnglishGoldDailyVipReport,
  renderEnglishGoldWeeklyPublicReport, renderEnglishGoldWeeklyVipReport,
} from "../../src/reporting/english-gold-message-renderer.mjs";

const signal = {
  signalId: "NX-GOLD-0001", direction: "SELL", entry: "3000.00", stopLoss: "3010.00",
  rr1: "2990.00", rr2: "2980.00", rr3: "2970.00", rr4: "2960.00",
  publishedAtTehran: "12:30",
};
test("initial signal preserves all supplied RR prices and uses the gold and SELL markers", () => {
  const result = renderEnglishGoldInitialSignal(signal);
  assert.equal(result.parseMode, "HTML");
  assert.match(result.text, /🪙 XAUUSD · GOLD/);
  assert.match(result.text, /🔻 <b>SELL<\/b>/);
  for (const price of [signal.rr1, signal.rr2, signal.rr3, signal.rr4]) assert.ok(result.text.includes(price));
  assert.match(result.text, /Risk management is mandatory/);
  assert.doesNotMatch(result.text, /Demo|Research|guaranteed profit|account type/i);
});
test("BUY marker and source precision are preserved", () => {
  const result = renderEnglishGoldInitialSignal({ ...signal, direction: "BUY", entry: "3000.005" });
  assert.match(result.text, /🔺 <b>BUY<\/b>/);
  assert.ok(result.text.includes("3000.005"));
});
test("dynamic HTML values are escaped", () => {
  const result = renderEnglishGoldInitialSignal({ ...signal, signalId: "NX<&>1" });
  assert.ok(result.text.includes("NX&lt;&amp;&gt;1"));
  assert.ok(!result.text.includes("NX<&>1"));
});
test("missing RR value fails closed", () => {
  assert.throws(() => renderEnglishGoldInitialSignal({ ...signal, rr3: null }), /invalid_rr3/);
});
test("TP1 lifecycle update uses supplied result pips", () => {
  const result = renderEnglishGoldLifecycleUpdate({ signalId: signal.signalId, direction: "SELL", eventType: "TP1_REACHED", resultPips: "+100" });
  assert.match(result.text, /Target 1 reached/);
  assert.match(result.text, /\+100 pips/);
});
test("risk-free lifecycle update includes final exit status and result", () => {
  const result = renderEnglishGoldLifecycleUpdate({ signalId: signal.signalId, direction: "SELL", eventType: "RISK_FREE_FINAL_EXIT", resultPips: "+65" });
  assert.match(result.text, /Final exit after Risk Free activation/);
  assert.match(result.text, /\+65 pips/);
  assert.doesNotMatch(result.text, /trailing exit/i);
});
test("stop-loss lifecycle update is distinct", () => {
  const result = renderEnglishGoldLifecycleUpdate({ signalId: signal.signalId, direction: "BUY", eventType: "STOP_LOSS_HIT", resultPips: "-100" });
  assert.match(result.text, /Stop Loss hit/);
  assert.match(result.text, /-100 pips/);
});
test("unsupported lifecycle classification fails closed", () => {
  assert.throws(() => renderEnglishGoldLifecycleUpdate({ signalId: signal.signalId, direction: "BUY", eventType: "TRAILING_EXIT", resultPips: "+10" }), /unsupported_lifecycle_event_type/);
});
const report = {
  periodLabel: "7 December 2026", periodTimeTehran: "00:00–24:00 Tehran",
  closedPositions: "5", winningPositions: "3", losingPositions: "2", winRate: "60%",
  totalPips: "+240", grossProfitBeforeCommission: "240.00", profitCurrency: "USD",
  hypotheticalUsdAt001Lot: "24.00", funLine: "Gold kept its own rhythm today.",
};
test("public daily report is a headline summary without individual position rows", () => {
  const result = renderEnglishGoldDailyPublicReport(report);
  assert.match(result.text, /Closed positions/);
  assert.match(result.text, /Winning positions/);
  assert.match(result.text, /Hypothetical 0.01-lot equivalent/);
  assert.match(result.text, /Gold kept its own rhythm/);
  assert.doesNotMatch(result.text, /Position details|NX-GOLD-0001/);
});
test("VIP daily report includes supplied position details; public report does not", () => {
  const input = { ...report, positions: [{ signalId: "NX-01", direction: "BUY", result: "+100 pips" }] };
  assert.match(renderEnglishGoldDailyVipReport(input).text, /NX-01/);
  assert.doesNotMatch(renderEnglishGoldDailyPublicReport(input).text, /NX-01/);
});
test("weekly VIP report renders only supplied daily breakdown values", () => {
  const result = renderEnglishGoldWeeklyVipReport({ ...report, dailyBreakdown: [
    { day: "Monday", result: "+100 pips" }, { day: "Tuesday", result: "-20 pips" },
  ] });
  assert.match(result.text, /Monday/);
  assert.match(result.text, /Tuesday/);
});
test("weekly public report preserves supplied headline values", () => {
  const result = renderEnglishGoldWeeklyPublicReport(report);
  assert.match(result.text, /\+240/);
  assert.match(result.text, /240.00 USD/);
});
test("unavailable pip and hypothetical USD values are omitted", () => {
  const result = renderEnglishGoldDailyPublicReport({ periodLabel: "Today", closedPositions: "0" });
  assert.doesNotMatch(result.text, /pips|\$|0.01-lot/i);
});
test("renderer enforces Telegram message length", () => {
  assert.throws(() => renderEnglishGoldDailyVipReport({
    periodLabel: "Today", closedPositions: "1",
    positions: Array.from({ length: 100 }, (_, i) => ({ signalId: "X".repeat(70) + i, direction: "BUY", result: "+1" })),
  }), /telegram_message_too_long/);
});
test("renderer is presentation-only and preserves numeric strings verbatim", () => {
  const result = renderEnglishGoldInitialSignal({ ...signal, rr1: "2990.12345" });
  assert.ok(result.text.includes("2990.12345"));
});
