import test from "node:test";
import assert from "node:assert/strict";
import { buildGoldInitialSignalViewModel } from "../../src/reporting/gold-signal-view-model.mjs";
import { renderPersianGoldInitialSignal } from "../../src/reporting/persian-gold-message-renderer.mjs";

const candidate = {
  symbol: "XAUUSD.ecn", signalId: "NX-GOLD-20261207-SELL",
  direction: "SELL", theoreticalEntry: 3000, stopLoss: 3010, risk: 10,
  theoreticalTakeProfit: 2960, digits: 2, publishedAtTehran: "12:30",
};

test("maps the audited one-TP source candidate into the approved four-level Persian signal", () => {
  const view = buildGoldInitialSignalViewModel(candidate);
  assert.deepEqual(
    { entry: view.entry, stopLoss: view.stopLoss, rr1: view.rr1, rr2: view.rr2, rr3: view.rr3, rr4: view.rr4 },
    { entry: "3000.00", stopLoss: "3010.00", rr1: "2990.00", rr2: "2980.00", rr3: "2970.00", rr4: "2960.00" },
  );
  const message = renderPersianGoldInitialSignal(view);
  assert.match(message.text, /RR1: <b>2990\.00<\/b>/);
  assert.match(message.text, /RR4: <b>2960\.00<\/b>/);
});

test("rejects non-XAUUSD symbols before constructing a customer view model", () => {
  assert.throws(() => buildGoldInitialSignalViewModel({ ...candidate, symbol: "XAGUSD" }), /exact_xauusd_symbol_required/);
});

test("rejects source candidate whose TP is not the source RR4", () => {
  assert.throws(() => buildGoldInitialSignalViewModel({ ...candidate, theoreticalTakeProfit: 2970 }), /source_take_profit_does_not_match_rr4/);
});

test("rejects missing source metadata instead of guessing a signal identity", () => {
  assert.throws(() => buildGoldInitialSignalViewModel({ ...candidate, signalId: "" }), /invalid_signal_id/);
});
