import test from "node:test";
import assert from "node:assert/strict";
import { reconcileMt5PositionDeals } from "../../src/reporting/mt5-position-reconciliation.mjs";
import { buildGoldAccountPerformanceReportViewModel } from "../../src/reporting/gold-account-performance-report-view-model.mjs";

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
const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
  currency: "USD",
};
const enumMetadata = { status: "COMPLETE", constants, packageVersion: "synthetic" };
const window = {
  kind: "DAILY", timeZone: "Asia/Tehran",
  startLocalDate: "2026-12-07", endLocalDateExclusive: "2026-12-08",
  startUtc: "2026-12-06T20:30:00.000Z", endUtcExclusive: "2026-12-07T20:30:00.000Z",
  boundary: "TEHRAN_LOCAL_MIDNIGHT",
};
function reconciledPosition(positionId, firstTicket, profit, closeTimeMsc) {
  const entry = {
    ticket: firstTicket, position_id: positionId, symbol: "XAUUSD.ecn",
    type: 0, entry: 0, reason: 3, volume: 0.01,
    time_msc: closeTimeMsc - 60_000, price: 3000,
    profit: 0, commission: 0, swap: 0, fee: 0,
  };
  const exit = {
    ticket: firstTicket + 1, position_id: positionId, symbol: "XAUUSD.ecn",
    type: 1, entry: 1, reason: 3, volume: 0.01,
    time_msc: closeTimeMsc, price: 3001,
    profit, commission: -0.1, swap: -0.02, fee: -0.01,
  };
  return reconcileMt5PositionDeals({
    status: "OK_WITH_ROWS", complete: true, sourceRowCount: 2,
    query: {
      kind: "POSITION_ID", position_id: positionId, filter: "DEAL_POSITION_ID",
      completeness_scope: "ALL_DEALS_MATCHING_POSITION_ID_PER_OFFICIAL_API",
    },
    account, symbol: { name: "XAUUSD.ecn", volume_step: 0.01 },
    terminal: { enumMetadata },
    rows: [{ rawDeal: entry }, { rawDeal: exit }],
    quarantinedRows: [],
  });
}

test("official position reconciliation outputs feed the gated report model without invented outcomes", () => {
  const closeOne = Date.parse("2026-12-07T10:00:00Z");
  const closeTwo = Date.parse("2026-12-07T11:00:00Z");
  const positions = [
    reconciledPosition(7001, 1001, 12.5, closeOne),
    reconciledPosition(7002, 1003, -3.25, closeTwo),
  ];
  for (const position of positions) {
    assert.equal(position.status, "CLOSED_RECONCILED");
    assert.equal(position.outcomeClassification, "UNCLASSIFIED");
  }
  const model = buildGoldAccountPerformanceReportViewModel({
    account, window,
    attestations: {
      sourceAttestationVerified: true,
      historySnapshotComplete: true,
      historyTimeBasisVerified: true,
      positionReconciliationComplete: true,
    },
    positions,
  });
  assert.equal(model.closedPositions, "2");
  assert.equal(model.grossProfitBeforeCommission, "9.25");
  assert.equal(model.grossProfitBasis, "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES");
  assert.equal(model.profitCurrency, "USD");
  assert.equal(Object.hasOwn(model, "totalPips"), false);
  assert.equal(Object.hasOwn(model, "winRate"), false);
});
