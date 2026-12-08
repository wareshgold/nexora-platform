import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPersianGoldInitialSignal, renderPersianGoldLifecycleUpdate,
  renderPersianGoldDailyPublicReport, renderPersianGoldDailyVipReport,
  renderPersianGoldWeeklyPublicReport, renderPersianGoldWeeklyVipReport,
} from "../../src/reporting/persian-gold-message-renderer.mjs";
import {
  renderEnglishGoldInitialSignal, renderEnglishGoldLifecycleUpdate,
  renderEnglishGoldDailyPublicReport, renderEnglishGoldDailyVipReport,
  renderEnglishGoldWeeklyPublicReport, renderEnglishGoldWeeklyVipReport,
} from "../../src/reporting/english-gold-message-renderer.mjs";

// One immutable synthetic input per message family is passed to both locales.
// These fixtures validate contract parity, not source readiness or trading outcomes.
const signal = Object.freeze({
  signalId: "NX-GOLD-CONTRACT-01", direction: "BUY", entry: "3000.005",
  stopLoss: "2990.005", rr1: "3010.005", rr2: "3020.005",
  rr3: "3030.005", rr4: "3040.005", publishedAtTehran: "12:30",
});
const lifecycle = Object.freeze({
  signalId: signal.signalId, direction: "BUY", eventType: "TP1_REACHED",
  resultPips: "+123.45", exitPrice: "3010.005", eventTimeTehran: "12:45",
});
const report = Object.freeze({
  periodLabel: "2026-12-07", periodTimeTehran: "00:00-24:00 Tehran",
  closedPositions: "5", winningPositions: "3", losingPositions: "2",
  winRate: "60.00%", totalPips: "+123.45",
  grossProfitBeforeCommission: "456.780", profitCurrency: "USD",
  hypotheticalUsdAt001Lot: "45.678", funLine: "Synthetic note <safe>",
});
const vipReport = Object.freeze({
  ...report,
  positions: Object.freeze([
    Object.freeze({ signalId: "NX-ROW-01", direction: "SELL", result: "-12.30 pips" }),
  ]),
  dailyBreakdown: Object.freeze([
    Object.freeze({ day: "Monday", result: "+123.45 pips" }),
    Object.freeze({ day: "Tuesday", result: "-12.30 pips" }),
  ]),
});

function rendered(fn, input) {
  const result = fn(input);
  assert.equal(result.parseMode, "HTML");
  assert.ok(result.text.length <= 4096);
  return result.text;
}
function assertSharedValues(persian, english, values) {
  for (const value of values) {
    assert.ok(persian.includes(value), "Persian output omitted shared value: " + value);
    assert.ok(english.includes(value), "English output omitted shared value: " + value);
  }
}

test("initial signal: both locales preserve the exact same source values", () => {
  const fa = rendered(renderPersianGoldInitialSignal, signal);
  const en = rendered(renderEnglishGoldInitialSignal, signal);
  assertSharedValues(fa, en, [
    signal.signalId, signal.direction, signal.entry, signal.stopLoss,
    signal.rr1, signal.rr2, signal.rr3, signal.rr4, signal.publishedAtTehran,
  ]);
});
test("lifecycle update: both locales preserve event identity and supplied result", () => {
  const fa = rendered(renderPersianGoldLifecycleUpdate, lifecycle);
  const en = rendered(renderEnglishGoldLifecycleUpdate, lifecycle);
  assertSharedValues(fa, en, [
    lifecycle.signalId, lifecycle.direction, lifecycle.resultPips,
    lifecycle.exitPrice, lifecycle.eventTimeTehran,
  ]);
});
test("public daily and weekly reports share metrics and never expose VIP rows", () => {
  for (const [faRenderer, enRenderer] of [
    [renderPersianGoldDailyPublicReport, renderEnglishGoldDailyPublicReport],
    [renderPersianGoldWeeklyPublicReport, renderEnglishGoldWeeklyPublicReport],
  ]) {
    const fa = rendered(faRenderer, { ...report, positions: vipReport.positions });
    const en = rendered(enRenderer, { ...report, positions: vipReport.positions });
    assertSharedValues(fa, en, [
      report.periodLabel, report.closedPositions, report.winningPositions,
      report.losingPositions, report.winRate, report.totalPips,
      report.grossProfitBeforeCommission, report.profitCurrency,
      report.hypotheticalUsdAt001Lot,
    ]);
    assert.ok(!fa.includes("NX-ROW-01"));
    assert.ok(!en.includes("NX-ROW-01"));
  }
});
test("VIP daily reports share supplied position rows", () => {
  const fa = rendered(renderPersianGoldDailyVipReport, vipReport);
  const en = rendered(renderEnglishGoldDailyVipReport, vipReport);
  assertSharedValues(fa, en, [
    vipReport.periodLabel, vipReport.closedPositions, "NX-ROW-01", "-12.30 pips",
  ]);
  assert.ok(!fa.includes("Monday"));
  assert.ok(!en.includes("Monday"));
});
test("VIP weekly reports share supplied position rows and daily breakdown", () => {
  const fa = rendered(renderPersianGoldWeeklyVipReport, vipReport);
  const en = rendered(renderEnglishGoldWeeklyVipReport, vipReport);
  assertSharedValues(fa, en, [
    vipReport.periodLabel, vipReport.closedPositions,
    "NX-ROW-01", "-12.30 pips", "Monday", "+123.45 pips", "Tuesday",
  ]);
});
test("both locales fail closed on missing shared required fields", () => {
  for (const [faRenderer, enRenderer] of [
    [renderPersianGoldInitialSignal, renderEnglishGoldInitialSignal],
    [renderPersianGoldLifecycleUpdate, renderEnglishGoldLifecycleUpdate],
    [renderPersianGoldDailyPublicReport, renderEnglishGoldDailyPublicReport],
    [renderPersianGoldDailyVipReport, renderEnglishGoldDailyVipReport],
    [renderPersianGoldWeeklyPublicReport, renderEnglishGoldWeeklyPublicReport],
    [renderPersianGoldWeeklyVipReport, renderEnglishGoldWeeklyVipReport],
  ]) {
    assert.throws(() => faRenderer({}), TypeError);
    assert.throws(() => enRenderer({}), TypeError);
  }
});
test("both locales escape the same untrusted dynamic text", () => {
  const fa = rendered(renderPersianGoldDailyPublicReport, report);
  const en = rendered(renderEnglishGoldDailyPublicReport, report);
  for (const output of [fa, en]) {
    assert.ok(output.includes("Synthetic note &lt;safe&gt;"));
    assert.ok(!output.includes("Synthetic note <safe>"));
  }
});
