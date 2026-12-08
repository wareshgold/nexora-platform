const BOOLEAN_FIELDS = Object.freeze([
  "sourceAttestationVerified",
  "historySnapshotComplete",
  "historyTimeBasisVerified",
  "positionReconciliationComplete",
  "pipPolicyApproved",
  "pipAggregationApproved",
  "hypotheticalUsdCalculationVerified",
  "lifecycleSemanticsApproved",
  "publicationIntegrationVerified",
  "channelPermissionsVerified",
  "telegramDeliveryContractVerified",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Fail-closed readiness evaluator. It checks explicit attestations only; it
 * does not create, infer, or approve any trading/reporting semantics.
 *
 * Core account reporting and optional metric families are gated separately:
 * unavailable pip/USD/lifecycle fields must not suppress otherwise verified
 * gross account-performance reporting. Source provenance remains mandatory.
 */
export function evaluateGoldReportReadiness(input) {
  if (!isRecord(input)) throw new TypeError("invalid_gold_report_readiness_input");
  for (const field of BOOLEAN_FIELDS) {
    if (input[field] !== undefined && typeof input[field] !== "boolean") {
      throw new TypeError("invalid_readiness_flag:" + field);
    }
  }
  const accountCurrency = input.accountCurrency ?? null;
  if (accountCurrency !== null &&
      (typeof accountCurrency !== "string" || !/^[A-Z]{3}$/.test(accountCurrency))) {
    throw new TypeError("invalid_account_currency");
  }

  const flags = Object.fromEntries(BOOLEAN_FIELDS.map((field) => [field, input[field] === true]));
  const blockers = [];
  const reportBlockers = [];
  const add = (condition, code) => { if (!condition) blockers.push(code); };
  const addReport = (condition, code) => { if (!condition) reportBlockers.push(code); };

  add(flags.sourceAttestationVerified, "LOCAL_RUNNER_SOURCE_ATTESTATION_MISSING");
  add(flags.historySnapshotComplete, "MT5_HISTORY_SNAPSHOT_INCOMPLETE");
  add(flags.historyTimeBasisVerified, "MT5_HISTORY_TIME_BASIS_UNVERIFIED");
  add(flags.positionReconciliationComplete, "POSITION_RECONCILIATION_INCOMPLETE");
  add(accountCurrency !== null, "ACCOUNT_CURRENCY_UNVERIFIED");

  // Source identity/provenance is part of the core report contract, not an
  // optional capability. A report without it cannot be published.
  addReport(flags.sourceAttestationVerified, "LOCAL_RUNNER_SOURCE_ATTESTATION_MISSING");
  addReport(flags.historySnapshotComplete, "MT5_HISTORY_SNAPSHOT_INCOMPLETE");
  addReport(flags.historyTimeBasisVerified, "MT5_HISTORY_TIME_BASIS_UNVERIFIED");
  addReport(flags.positionReconciliationComplete, "POSITION_RECONCILIATION_INCOMPLETE");
  addReport(accountCurrency !== null, "ACCOUNT_CURRENCY_UNVERIFIED");

  const accountPerformanceReady = reportBlockers.length === 0;
  const pipMetricsReady = accountPerformanceReady &&
    flags.pipPolicyApproved && flags.pipAggregationApproved;
  const hypotheticalUsdReady = accountPerformanceReady &&
    accountCurrency === "USD" && flags.hypotheticalUsdCalculationVerified;
  const vipLifecycleReady = flags.sourceAttestationVerified &&
    flags.positionReconciliationComplete && flags.lifecycleSemanticsApproved;

  add(flags.pipPolicyApproved, "GOLD_PIP_UNIT_NOT_APPROVED");
  add(flags.pipAggregationApproved, "PIP_AGGREGATION_NOT_APPROVED");
  add(flags.hypotheticalUsdCalculationVerified && accountCurrency === "USD",
    "HYPOTHETICAL_USD_001_LOT_NOT_VERIFIED");
  add(flags.lifecycleSemanticsApproved, "VIP_LIFECYCLE_SEMANTICS_UNAPPROVED");
  add(flags.publicationIntegrationVerified, "PUBLICATION_OUTBOX_INTEGRATION_UNVERIFIED");
  add(flags.channelPermissionsVerified, "TELEGRAM_CHANNEL_PERMISSIONS_UNVERIFIED");
  add(flags.telegramDeliveryContractVerified, "TELEGRAM_DELIVERY_EVIDENCE_UNVERIFIED");

  // Core gross account-performance reporting does not depend on optional
  // pip, hypothetical USD, or VIP lifecycle classifications.
  const numericalReportReady = accountPerformanceReady;
  const telegramPublicationReady = numericalReportReady &&
    flags.publicationIntegrationVerified && flags.channelPermissionsVerified &&
    flags.telegramDeliveryContractVerified;
  const vipLifecyclePublicationReady = vipLifecycleReady &&
    flags.publicationIntegrationVerified && flags.channelPermissionsVerified &&
    flags.telegramDeliveryContractVerified;

  return Object.freeze({
    status: telegramPublicationReady ? "READY_FOR_PUBLICATION" :
      (numericalReportReady ? "NUMERICAL_REPORT_READY" : "BLOCKED"),
    accountPerformanceReady,
    pipMetricsReady,
    hypotheticalUsdReady,
    vipLifecycleReady,
    numericalReportReady,
    telegramPublicationReady,
    vipLifecyclePublicationReady,
    accountCurrency,
    blockers: Object.freeze(blockers),
    reportBlockers: Object.freeze(reportBlockers),
    evaluatedFlags: Object.freeze(flags),
  });
}
