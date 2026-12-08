import test from "node:test";
import assert from "node:assert/strict";
import { evaluateGoldReportReadiness } from "../../src/reporting/gold-report-readiness-gate.mjs";

const completeInput = {
  sourceAttestationVerified: true,
  historySnapshotComplete: true,
  historyTimeBasisVerified: true,
  positionReconciliationComplete: true,
  accountCurrency: "USD",
  pipPolicyApproved: true,
  pipAggregationApproved: true,
  hypotheticalUsdCalculationVerified: true,
  lifecycleSemanticsApproved: true,
  publicationIntegrationVerified: true,
  channelPermissionsVerified: true,
  telegramDeliveryContractVerified: true,
};

test("all explicit core and optional attestations enable their respective capabilities", () => {
  const result = evaluateGoldReportReadiness(completeInput);
  assert.equal(result.status, "READY_FOR_PUBLICATION");
  assert.equal(result.accountPerformanceReady, true);
  assert.equal(result.pipMetricsReady, true);
  assert.equal(result.hypotheticalUsdReady, true);
  assert.equal(result.vipLifecycleReady, true);
  assert.equal(result.vipLifecyclePublicationReady, true);
  assert.equal(result.numericalReportReady, true);
  assert.equal(result.telegramPublicationReady, true);
  assert.deepEqual(result.blockers, []);
  assert.deepEqual(result.reportBlockers, []);
});

test("missing source/history/reconciliation evidence blocks numerical reporting", () => {
  const result = evaluateGoldReportReadiness({});
  assert.equal(result.status, "BLOCKED");
  assert.equal(result.accountPerformanceReady, false);
  assert.equal(result.numericalReportReady, false);
  assert.equal(result.telegramPublicationReady, false);
  assert.ok(result.blockers.includes("LOCAL_RUNNER_SOURCE_ATTESTATION_MISSING"));
  assert.ok(result.reportBlockers.includes("LOCAL_RUNNER_SOURCE_ATTESTATION_MISSING"));
  assert.ok(result.reportBlockers.includes("MT5_HISTORY_SNAPSHOT_INCOMPLETE"));
  assert.ok(result.reportBlockers.includes("MT5_HISTORY_TIME_BASIS_UNVERIFIED"));
  assert.ok(result.reportBlockers.includes("POSITION_RECONCILIATION_INCOMPLETE"));
});

test("missing source attestation alone blocks core reporting and Telegram publication", () => {
  const result = evaluateGoldReportReadiness({
    ...completeInput,
    sourceAttestationVerified: false,
  });
  assert.equal(result.accountPerformanceReady, false);
  assert.equal(result.numericalReportReady, false);
  assert.equal(result.telegramPublicationReady, false);
  assert.equal(result.status, "BLOCKED");
  assert.ok(result.reportBlockers.includes("LOCAL_RUNNER_SOURCE_ATTESTATION_MISSING"));
});

test("non-USD account suppresses hypothetical USD but does not block gross account reporting", () => {
  const result = evaluateGoldReportReadiness({ ...completeInput, accountCurrency: "EUR" });
  assert.equal(result.accountPerformanceReady, true);
  assert.equal(result.pipMetricsReady, true);
  assert.equal(result.hypotheticalUsdReady, false);
  assert.equal(result.numericalReportReady, true);
  assert.equal(result.telegramPublicationReady, true);
  assert.equal(result.status, "READY_FOR_PUBLICATION");
  assert.ok(result.blockers.includes("HYPOTHETICAL_USD_001_LOT_NOT_VERIFIED"));
  assert.deepEqual(result.reportBlockers, []);
});

test("missing pip approval suppresses pip fields without blocking the core performance report", () => {
  const result = evaluateGoldReportReadiness({ ...completeInput, pipPolicyApproved: false });
  assert.equal(result.accountPerformanceReady, true);
  assert.equal(result.pipMetricsReady, false);
  assert.equal(result.numericalReportReady, true);
  assert.equal(result.telegramPublicationReady, true);
  assert.equal(result.status, "READY_FOR_PUBLICATION");
  assert.ok(result.blockers.includes("GOLD_PIP_UNIT_NOT_APPROVED"));
  assert.deepEqual(result.reportBlockers, []);
});

test("lifecycle and publication readiness are independent of core account reporting", () => {
  const result = evaluateGoldReportReadiness({
    ...completeInput,
    lifecycleSemanticsApproved: false,
    publicationIntegrationVerified: false,
  });
  assert.equal(result.accountPerformanceReady, true);
  assert.equal(result.numericalReportReady, true);
  assert.equal(result.vipLifecycleReady, false);
  assert.equal(result.vipLifecyclePublicationReady, false);
  assert.equal(result.telegramPublicationReady, false);
});

test("invalid inputs and non-boolean attestations are rejected", () => {
  assert.throws(() => evaluateGoldReportReadiness(null), /invalid_gold_report_readiness_input/);
  assert.throws(() => evaluateGoldReportReadiness({ historySnapshotComplete: "yes" }),
    /invalid_readiness_flag:historySnapshotComplete/);
  assert.throws(() => evaluateGoldReportReadiness({ accountCurrency: "usd" }),
    /invalid_account_currency/);
});
