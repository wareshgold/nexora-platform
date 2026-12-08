import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMt5PositionDeals } from "../../src/reporting/mt5-position-reconciliation.mjs";

const constants = {
  DEAL_TYPE_BUY: 0, DEAL_TYPE_SELL: 1, DEAL_TYPE_BALANCE: 2, DEAL_TYPE_CREDIT: 3,
  DEAL_TYPE_CHARGE: 4, DEAL_TYPE_CORRECTION: 5, DEAL_TYPE_BONUS: 6,
  DEAL_TYPE_COMMISSION: 7, DEAL_TYPE_COMMISSION_DAILY: 8, DEAL_TYPE_COMMISSION_MONTHLY: 9,
  DEAL_TYPE_COMMISSION_AGENT_DAILY: 10, DEAL_TYPE_COMMISSION_AGENT_MONTHLY: 11,
  DEAL_TYPE_INTEREST: 12, DEAL_TYPE_BUY_CANCELED: 13, DEAL_TYPE_SELL_CANCELED: 14,
  DEAL_TYPE_DIVIDEND: 15, DEAL_TYPE_DIVIDEND_FRANKED: 16, DEAL_TYPE_TAX: 17,
  DEAL_ENTRY_IN: 0, DEAL_ENTRY_OUT: 1, DEAL_ENTRY_INOUT: 2, DEAL_ENTRY_OUT_BY: 3,
  DEAL_REASON_CLIENT: 0, DEAL_REASON_MOBILE: 1, DEAL_REASON_WEB: 2, DEAL_REASON_EXPERT: 3,
  DEAL_REASON_SL: 4, DEAL_REASON_TP: 5, DEAL_REASON_SO: 6, DEAL_REASON_ROLLOVER: 7,
  DEAL_REASON_VMARGIN: 8, DEAL_REASON_SPLIT: 9, DEAL_REASON_CORPORATE_ACTION: 10,
};
const base = {
  status: "OK_WITH_ROWS", complete: true,
  query: { kind: "POSITION_ID", position_id: 7001, filter: "DEAL_POSITION_ID",
    completeness_scope: "ALL_DEALS_MATCHING_POSITION_ID_PER_OFFICIAL_API" },
  account: {
    serverNamespace: "OtetGroup-MT5",
    accountFingerprint: "sha256:" + "a".repeat(64),
    currency: "USD",
  },
  symbol: { name: "XAUUSD.ecn", volume_step: 0.01 },
  terminal: { enumMetadata: { status: "COMPLETE", constants, packageVersion: "synthetic" } },
  quarantinedRows: [],
};
function deal(ticket, type, entry, volume, extra = {}) {
  return { ticket, position_id: 7001, symbol: "XAUUSD.ecn", type, entry,
    reason: 3, volume, time_msc: ticket * 1000, price: 3000,
    profit: 0, commission: 0, swap: 0, fee: 0, ...extra };
}
function batch(deals, overrides = {}) {
  return { ...base, sourceRowCount: deals.length,
    rows: deals.map((rawDeal) => ({ rawDeal })), ...overrides };
}

test("reconciles multiple entry fills and multiple partial exits to a fully closed position", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
    deal(2, 0, 0, 0.02),
    deal(3, 1, 1, 0.01, { profit: 5, commission: -0.1 }),
    deal(4, 1, 1, 0.02, { profit: 12, commission: -0.2, reason: 5 }),
  ]));
  assert.equal(result.status, "CLOSED_RECONCILED");
  assert.equal(result.positionCompletion, "CLOSED_BY_IN_OUT_VOLUME_MATCH");
  assert.equal(result.direction, "BUY");
  assert.equal(result.entryVolume, 0.03);
  assert.equal(result.exitVolume, 0.03);
  assert.equal(result.remainingVolume, 0);
  assert.equal(result.closeTimeMsc, 4000);
  assert.equal(result.grossProfitBeforeCommission, 17);
  assert.ok(Math.abs(result.commissionTotal - (-0.3)) < 1e-12);
  assert.equal(result.outcomeClassification, "UNCLASSIFIED");
  assert.deepEqual(result.entryDealTickets, [1, 2]);
  assert.deepEqual(result.exitDealTickets, [3, 4]);
  assert.deepEqual(result.reasonEvidence, [{ dealTicket: 1, reason: "EXPERT_ADVISOR_EXECUTION_REASON" },
    { dealTicket: 2, reason: "EXPERT_ADVISOR_EXECUTION_REASON" },
    { dealTicket: 3, reason: "EXPERT_ADVISOR_EXECUTION_REASON" },
    { dealTicket: 4, reason: "TAKE_PROFIT_ACTIVATION_REASON" }]);
});

test("supports a sell position closed by buy exit deals", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 1, 0, 0.02),
    deal(2, 0, 1, 0.02, { profit: 8, reason: 4 }),
  ]));
  assert.equal(result.status, "CLOSED_RECONCILED");
  assert.equal(result.direction, "SELL");
  assert.equal(result.grossProfitBeforeCommission, 8);
  assert.equal(result.reasonEvidence[1].reason, "STOP_LOSS_ACTIVATION_REASON");
});

test("partial exit with remaining volume is not counted as a completed position", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.03),
    deal(2, 1, 1, 0.01, { profit: 3 }),
  ]));
  assert.equal(result.status, "OPEN_VOLUME_REMAINS");
  assert.equal(result.positionCompletion, "NOT_CLOSED");
  assert.equal(result.closeTimeMsc, null);
  assert.equal(result.remainingVolume, 0.02);
  assert.equal(result.grossProfitBeforeCommission, null);
});

test("reversal and close-by are explicit review blockers, never guessed", () => {
  const reversal = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
    deal(2, 1, 2, 0.02),
  ]));
  assert.equal(reversal.status, "REVIEW_REQUIRED");
  assert.equal(reversal.reason, "REVERSAL_CLOSE_BY_OR_CANCELLED_DEAL_REQUIRES_POLICY");
  const closeBy = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
    deal(2, 1, 3, 0.01),
  ]));
  assert.equal(closeBy.status, "REVIEW_REQUIRED");
});

test("incomplete scope, missing metadata, and quarantined rows block reconciliation", () => {
  assert.equal(reconcileMt5PositionDeals(batch([deal(1, 0, 0, 0.01)], { complete: false })).status, "BLOCKED");
  assert.equal(reconcileMt5PositionDeals(batch([deal(1, 0, 0, 0.01)], {
    terminal: { enumMetadata: { status: "PARTIAL", constants: {} } },
  })).reason, "MT5_ENUM_METADATA_INCOMPLETE");
  assert.equal(reconcileMt5PositionDeals(batch([deal(1, 0, 0, 0.01)], {
    quarantinedRows: [{ reason: "POSITION_SYMBOL_MISMATCH" }],
  })).status, "BLOCKED");
});

test("source row count must cover accepted and quarantined records exactly", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
  ], { sourceRowCount: 2 }));
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.reason, "POSITION_HISTORY_SCOPE_OR_COMPLETENESS_UNVERIFIED");
});

test("identity conflicts, ambiguous time order, and unaligned volumes fail closed", () => {
  assert.equal(reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01), deal(2, 1, 1, 0.01),
  ], { rows: [{ rawDeal: deal(1, 0, 0, 0.01) }, { rawDeal: { ...deal(2, 1, 1, 0.01), position_id: 9 } }] })).reason,
  "POSITION_DEAL_IDENTITY_CONFLICT");
  assert.equal(reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01), deal(2, 1, 1, 0.01, { time_msc: 1000 }),
  ])).reason, "DEAL_ORDER_WITHIN_MILLISECOND_AMBIGUOUS");
  assert.equal(reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.015),
  ])).reason, "DEAL_VOLUME_NOT_ALIGNED_TO_BROKER_STEP");
});

test("balance and commission deal types do not change position volume", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
    deal(2, 2, 0, 0, { position_id: 7001, volume: 0, profit: 0 }),
    deal(3, 1, 1, 0.01, { profit: 6 }),
  ]));
  assert.equal(result.status, "CLOSED_RECONCILED");
  assert.equal(result.grossProfitBeforeCommission, 6);
});

test("missing profit suppresses gross amount without changing closure evidence", () => {
  const result = reconcileMt5PositionDeals(batch([
    deal(1, 0, 0, 0.01),
    deal(2, 1, 1, 0.01, { profit: undefined }),
  ]));
  assert.equal(result.status, "CLOSED_RECONCILED");
  assert.equal(result.grossProfitBeforeCommission, null);
});
