import test from "node:test";
import assert from "node:assert/strict";
import { projectGoldRrPriceLevels } from "../../src/reporting/gold-rr-price-projection.mjs";

test("BUY projects RR1-RR3 from source risk and preserves source TP as RR4", () => {
  const result = projectGoldRrPriceLevels({
    direction: "BUY", theoreticalEntry: 3000, stopLoss: 2990, risk: 10,
    theoreticalTakeProfit: 3040, digits: 2,
  });
  assert.deepEqual(result, {
    rr1: "3010.00", rr2: "3020.00", rr3: "3030.00", rr4: "3040.00",
  });
  assert.equal(Object.isFrozen(result), true);
});

test("SELL projects RR1-RR3 downwards and preserves source TP as RR4", () => {
  const result = projectGoldRrPriceLevels({
    direction: "SELL", theoreticalEntry: 3000, stopLoss: 3010, risk: 10,
    theoreticalTakeProfit: 2960, digits: 2,
  });
  assert.deepEqual(result, {
    rr1: "2990.00", rr2: "2980.00", rr3: "2970.00", rr4: "2960.00",
  });
});

test("preserves source precision without inventing additional price decimals", () => {
  const result = projectGoldRrPriceLevels({
    direction: "BUY", theoreticalEntry: 3000.125, stopLoss: 2999.875,
    risk: 0.25, theoreticalTakeProfit: 3001.125, digits: 3,
  });
  assert.deepEqual(result, {
    rr1: "3000.375", rr2: "3000.625", rr3: "3000.875", rr4: "3001.125",
  });
});

test("rejects a source risk inconsistent with Entry and SL", () => {
  assert.throws(() => projectGoldRrPriceLevels({
    direction: "BUY", theoreticalEntry: 3000, stopLoss: 2990, risk: 9,
    theoreticalTakeProfit: 3036, digits: 2,
  }), /source_risk_does_not_match_entry_stop_loss/);
});

test("rejects source TP inconsistent with the configured RR4 level", () => {
  assert.throws(() => projectGoldRrPriceLevels({
    direction: "BUY", theoreticalEntry: 3000, stopLoss: 2990, risk: 10,
    theoreticalTakeProfit: 3030, digits: 2,
  }), /source_take_profit_does_not_match_rr4/);
});

test("rejects unsupported directions, non-finite values and invalid precision", () => {
  const base = {
    direction: "BUY", theoreticalEntry: 3000, stopLoss: 2990, risk: 10,
    theoreticalTakeProfit: 3040, digits: 2,
  };
  assert.throws(() => projectGoldRrPriceLevels({ ...base, direction: "LONG" }), /invalid_direction/);
  assert.throws(() => projectGoldRrPriceLevels({ ...base, risk: Number.NaN }), /invalid_risk/);
  assert.throws(() => projectGoldRrPriceLevels({ ...base, digits: 9 }), /invalid_digits/);
});

test("RR4 is the source TP, not a replacement value calculated by the projection", () => {
  const result = projectGoldRrPriceLevels({
    direction: "SELL", theoreticalEntry: 3000, stopLoss: 3010, risk: 10,
    theoreticalTakeProfit: 2960.001, digits: 2,
  });
  assert.equal(result.rr4, "2960.00");
});
