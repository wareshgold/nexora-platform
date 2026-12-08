import test from "node:test";
import assert from "node:assert/strict";
import { renderGoldMessage } from "../../src/reporting/gold-message-renderer.mjs";

const signal = {
  signalId: "NX-FACADE-01", direction: "SELL", entry: "3000.00",
  stopLoss: "3010.00", rr1: "2990.00", rr2: "2980.00",
  rr3: "2970.00", rr4: "2960.00",
};
const lifecycle = {
  signalId: "NX-FACADE-01", direction: "SELL",
  eventType: "TP1_REACHED", resultPips: "+100",
};
const report = { periodLabel: "Today", closedPositions: "1" };
const vip = {
  ...report,
  positions: [{ signalId: "NX-VIP-01", direction: "BUY", result: "+10 pips" }],
  dailyBreakdown: [{ day: "Monday", result: "+10 pips" }],
};

const cases = [
  ["initialSignal", signal],
  ["lifecycleUpdate", lifecycle],
  ["dailyPublicReport", report],
  ["dailyVipReport", vip],
  ["weeklyPublicReport", report],
  ["weeklyVipReport", vip],
];

test("locale facade dispatches all six message families to both renderers", () => {
  for (const [messageType, viewModel] of cases) {
    for (const locale of ["fa", "en"]) {
      const result = renderGoldMessage({ locale, messageType, viewModel });
      assert.equal(result.parseMode, "HTML");
      assert.ok(result.text.length > 0);
      assert.ok(result.text.length <= 4096);
    }
  }
});
test("locale facade preserves supplied signal values", () => {
  for (const locale of ["fa", "en"]) {
    const result = renderGoldMessage({ locale, messageType: "initialSignal", viewModel: signal });
    for (const value of [signal.signalId, signal.entry, signal.stopLoss, signal.rr1, signal.rr2, signal.rr3, signal.rr4]) {
      assert.ok(result.text.includes(value));
    }
  }
});
test("locale facade rejects unknown locale, message type, and malformed view model", () => {
  assert.throws(() => renderGoldMessage({ locale: "fr", messageType: "initialSignal", viewModel: signal }),
    /unsupported_gold_message_locale/);
  for (const messageType of ["unknown", "constructor", "toString", "__proto__"]) {
    assert.throws(() => renderGoldMessage({ locale: "en", messageType, viewModel: signal }),
      /unsupported_gold_message_type/);
  }
  assert.throws(() => renderGoldMessage({ locale: "en", messageType: "initialSignal", viewModel: null }),
    /invalid_gold_message_view_model/);
});
