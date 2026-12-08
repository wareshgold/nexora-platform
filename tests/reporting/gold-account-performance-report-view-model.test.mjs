import test from "node:test";
import assert from "node:assert/strict";
import { buildGoldAccountPerformanceReportViewModel } from "../../src/reporting/gold-account-performance-report-view-model.mjs";
import { renderPersianGoldDailyPublicReport } from "../../src/reporting/persian-gold-message-renderer.mjs";
import { renderEnglishGoldDailyPublicReport } from "../../src/reporting/english-gold-message-renderer.mjs";
import { renderGoldMessage } from "../../src/reporting/gold-message-renderer.mjs";

const account = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
  currency: "USD",
};
const window = {
  kind: "DAILY",
  timeZone: "Asia/Tehran",
  startLocalDate: "2026-12-07",
  endLocalDateExclusive: "2026-12-08",
  startUtc: "2026-12-06T20:30:00.000Z",
  endUtcExclusive: "2026-12-07T20:30:00.000Z",
  boundary: "TEHRAN_LOCAL_MIDNIGHT",
};
const attestations = {
  sourceAttestationVerified: true,
  historySnapshotComplete: true,
  historyTimeBasisVerified: true,
  positionReconciliationComplete: true,
};
function position(positionId, profit, closeTimeMsc = Date.parse("2026-12-07T10:00:00Z")) {
  return {
    status: "CLOSED_RECONCILED", positionCompletion: "CLOSED_BY_IN_OUT_VOLUME_MATCH",
    outcomeClassification: "UNCLASSIFIED", positionId, symbol: "XAUUSD.ecn",
    accountCurrency: "USD", financialCurrency: "USD",
    closeTimeMsc, grossProfitBeforeCommission: profit,
  };
}
function build(positions, overrides = {}) {
  return buildGoldAccountPerformanceReportViewModel({
    account, window, attestations, positions, ...overrides,
  });
}

test("builds a conservative gross account report from reconciled closed positions", () => {
  const result = build([position(1, 0.1), position(2, 0.2)]);
  assert.deepEqual(result, {
    periodLabel: "2026-12-07",
    periodTimeTehran: "Asia/Tehran · full calendar day",
    closedPositions: "2",
    grossProfitBeforeCommission: "0.3",
    grossProfitBasis: "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES",
    profitCurrency: "USD",
  });
  assert.equal(Object.hasOwn(result, "totalPips"), false);
  assert.equal(Object.hasOwn(result, "winRate"), false);
  assert.equal(Object.hasOwn(result, "winningPositions"), false);
  assert.equal(Object.hasOwn(result, "losingPositions"), false);
});
test("weekly label uses the final included local date, not the exclusive boundary", () => {
  const weeklyWindow = {
    ...window, kind: "WEEKLY",
    startLocalDate: "2026-11-30", endLocalDateExclusive: "2026-12-05",
    startUtc: "2026-11-29T20:30:00.000Z",
    endUtcExclusive: "2026-12-04T20:30:00.000Z",
  };
  assert.equal(build([], { window: weeklyWindow }).periodLabel, "2026-11-30 – 2026-12-04");
});
test("weekly window must follow the configured Monday-to-Saturday Tehran boundary", () => {
  assert.throws(() => build([], { window: {
    ...window, kind: "WEEKLY",
    startLocalDate: "2026-12-01", endLocalDateExclusive: "2026-12-06",
    startUtc: "2026-11-30T20:30:00.000Z",
    endUtcExclusive: "2026-12-05T20:30:00.000Z",
  } }), /invalid_gold_report_weekday_boundaries/);
});
test("both locale renderers disclose the exact source profit basis and exclusions", () => {
  const model = build([position(1, 12.5)]);
  const fa = renderPersianGoldDailyPublicReport(model).text;
  const en = renderEnglishGoldDailyPublicReport(model).text;
  assert.match(fa, /DEAL_PROFIT/);
  assert.match(fa, /کمیسیون، سواپ و کارمزد را شامل نمی‌شود/);
  assert.match(en, /DEAL_PROFIT only/);
  assert.match(en, /excludes commission, swap, and fees/i);
});
test("the attested account model flows through the shared locale facade unchanged", () => {
  const model = build([position(7, 42.125)]);
  for (const locale of ["fa", "en"]) {
    for (const messageType of ["dailyPublicReport", "weeklyPublicReport"]) {
      const result = renderGoldMessage({ locale, messageType, viewModel: model });
      assert.equal(result.parseMode, "HTML");
      assert.ok(result.text.includes("2026-12-07"));
      assert.ok(result.text.includes("42.125 USD"));
      assert.ok(result.text.includes("DEAL_PROFIT"));
      assert.doesNotMatch(result.text, /Total pips|مجموع پیپ|Win rate|نرخ موفقیت/i);
    }
  }
});
test("valid complete empty history yields a zero-position report", () => {
  assert.equal(build([]).closedPositions, "0");
  assert.equal(build([]).grossProfitBeforeCommission, "0");
});
test("decimal aggregation avoids binary floating-point display artifacts", () => {
  const result = build([position(1, 0.1), position(2, 0.2), position(3, -0.05)]);
  assert.equal(result.grossProfitBeforeCommission, "0.25");
});
test("missing source, history, time, or reconciliation attestation blocks", () => {
  for (const field of Object.keys(attestations)) {
    assert.throws(() => build([], { attestations: { ...attestations, [field]: false } }),
      new RegExp("gold_account_report_blocked:" + field));
  }
});
test("open, ambiguous, or unreconciled position blocks the entire snapshot", () => {
  assert.throws(() => build([{ ...position(1, 10), status: "OPEN_VOLUME_REMAINS" }]),
    /position_not_closed_reconciled/);
  assert.throws(() => build([{ ...position(1, 10), status: "REVIEW_REQUIRED" }]),
    /position_not_closed_reconciled/);
});
test("duplicate position identity blocks instead of double counting", () => {
  assert.throws(() => build([position(1, 10), position(1, 10)]),
    /position_identity_invalid/);
});
test("non-gold, currency mismatch, and out-of-window records block", () => {
  assert.throws(() => build([{ ...position(1, 10), symbol: "EURUSD" }]),
    /non_gold_position/);
  assert.throws(() => build([{ ...position(1, 10), financialCurrency: "EUR" }]),
    /currency_mismatch/);
  assert.throws(() => build([position(1, 10, Date.parse("2026-12-08T00:00:00Z"))]),
    /close_time_outside_window/);
});
test("non-UTC or non-ISO time bounds are rejected", () => {
  assert.throws(() => build([], { window: { ...window, startUtc: "2026-12-06T20:30:00+00:00" } }),
    /invalid_window_start_utc/);
  assert.throws(() => build([], { window: { ...window, startLocalDate: "December 7, 2026" } }),
    /invalid_window_start_local_date/);
});
test("UTC boundaries must be valid instants at exact Tehran local midnight", () => {
  assert.throws(() => build([], { window: { ...window, startUtc: "2026-12-06T20:31:00.000Z" } }),
    /invalid_window_start_tehran_boundary/);
  assert.throws(() => build([], { window: { ...window, startUtc: "2026-02-31T20:30:00.000Z" } }),
    /invalid_window_start_utc/);
  assert.throws(() => build([], { window: {
    ...window, kind: "WEEKLY", startLocalDate: "2026-12-01",
    endLocalDateExclusive: "2026-12-09",
  } }), /invalid_gold_report_local_date_range/);
});
test("a forged closed status without reconciler completion evidence is rejected", () => {
  assert.throws(() => build([{ ...position(1, 10), positionCompletion: "NOT_DETERMINED" }]),
    /position_not_closed_reconciled/);
});
test("unsupported time-zone/window contracts and invalid money values block", () => {
  assert.throws(() => build([], { window: { ...window, timeZone: "UTC" } }),
    /unsupported_gold_report_window/);
  assert.throws(() => build([position(1, Number.NaN)]), /invalid_gross_profit_0/);
});
