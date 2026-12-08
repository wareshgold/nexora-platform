import { createHash } from "node:crypto";
import { authorizeMt5ReportRebuild } from "./mt5-report-reconciliation-policy.mjs";

const SHA256 = /^[a-f0-9]{64}$/;
const SOURCE_FLAGS = Object.freeze([
  "sourceAttestationVerified",
  "historySnapshotComplete",
  "historyTimeBasisVerified",
  "positionReconciliationComplete",
]);
const CHANGE_CLASSES = new Set(["ADDITIONS_OBSERVED", "REMOVALS_OBSERVED", "PAYLOAD_CHANGES_OBSERVED", "MIXED_CHANGES_OBSERVED"]);
const PUBLICATION_FLAGS = Object.freeze([
  "publicationIntegrationVerified",
  "channelPermissionsVerified",
  "telegramDeliveryContractVerified",
]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function sha256(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
function digest(value) {
  return sha256(stableJson(value));
}
function blocked(code, details = {}) {
  return {
    state: code,
    candidateValidated: false,
    publicationReady: false,
    mayPublish: false,
    maySupersedePriorReport: false,
    blockers: [code],
    ...details,
  };
}
function exactText(value) {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}
function exactDigest(value) {
  return typeof value === "string" && SHA256.test(value);
}
function validUtc(value) {
  if (!exactText(value) ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) &&
    new Date(timestamp).toISOString().replace(/\.000Z$/, "Z") === value;
}

/**
 * Validate a rebuilt report candidate against independently supplied source,
 * reconciliation, and position attestations. This is a gate, not an attestor.
 */
export function validateGoldReportRevisionCandidate(input = {}) {
  if (!isRecord(input) || !isRecord(input.priorReport) ||
      !isRecord(input.comparison) || !isRecord(input.reviewApproval) || !isRecord(input.decision) || !isRecord(input.reviewerAttestation) ||
      !isRecord(input.candidate) || !isRecord(input.sourceEvidence) ||
      !isRecord(input.attestations) || !isRecord(input.reportModel)) {
    return blocked("BLOCKED_REVISION_VALIDATION_INPUT_INVALID");
  }

  const { priorReport, comparison, reviewApproval, candidate, sourceEvidence, attestations, reportModel } = input;
  if (!exactText(priorReport.reportId) || !exactDigest(priorReport.reportDigest) ||
      priorReport.publicationStatus !== "CURRENT_AT_PUBLICATION" || priorReport.reviewStatus !== "UNDER_REVIEW") {
    return blocked("BLOCKED_PRIOR_REPORT_NOT_UNDER_REVIEW");
  }
  const independentlyAuthorized = authorizeMt5ReportRebuild({
    comparison, priorReport, decision: input.decision,
    reviewerAttestation: input.reviewerAttestation,
  });
  if (independentlyAuthorized.state !== "REBUILD_PREPARATION_AUTHORIZED" ||
      reviewApproval.state !== independentlyAuthorized.state ||
      reviewApproval.action !== independentlyAuthorized.action ||
      reviewApproval.priorReportId !== independentlyAuthorized.priorReportId ||
      reviewApproval.priorReportDigest !== independentlyAuthorized.priorReportDigest ||
      reviewApproval.decisionDigest !== independentlyAuthorized.decisionDigest ||
      reviewApproval.reviewerAttestationDigest !== independentlyAuthorized.reviewerAttestationDigest ||
      reviewApproval.mayPublish !== false ||
      reviewApproval.maySupersedePriorReport !== false) {
    return blocked("BLOCKED_REVIEW_APPROVAL_NOT_BOUND");
  }
  if (comparison.state !== "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED" ||
      !CHANGE_CLASSES.has(comparison.classification) ||
      comparison.historySnapshotComplete !== false ||
      comparison.timestampBasisVerified !== false ||
      comparison.previousSnapshotId !== reviewApproval.previousSnapshotId ||
      comparison.currentSnapshotId !== reviewApproval.currentSnapshotId ||
      comparison.previousSnapshotDigest !== reviewApproval.previousSnapshotDigest ||
      comparison.currentSnapshotDigest !== reviewApproval.currentSnapshotDigest ||
      !exactDigest(comparison.previousSnapshotDigest) ||
      !exactDigest(comparison.currentSnapshotDigest)) {
    return blocked("BLOCKED_COMPARISON_REVIEW_BINDING_MISMATCH");
  }
  if (!exactText(candidate.reportId) || candidate.reportId === priorReport.reportId ||
      candidate.supersedesReportId !== null ||
      candidate.publicationStatus !== "UNPUBLISHED_CANDIDATE" ||
      !validUtc(candidate.createdAtUtc) ||
      !isRecord(candidate.content) ||
      !exactDigest(candidate.contentDigest) ||
      digest(candidate.content) !== candidate.contentDigest) {
    return blocked("BLOCKED_CANDIDATE_IDENTITY_OR_CONTENT_DIGEST_INVALID");
  }
  if (!exactText(sourceEvidence.snapshotId) ||
      sourceEvidence.snapshotId !== comparison.currentSnapshotId ||
      !exactDigest(sourceEvidence.snapshotDigest) ||
      sourceEvidence.snapshotDigest !== comparison.currentSnapshotDigest ||
      !exactText(sourceEvidence.accountServerNamespace) ||
      !/^sha256:[a-f0-9]{64}$/.test(sourceEvidence.accountFingerprint ?? "") ||
      !exactText(sourceEvidence.symbol) ||
      !exactText(sourceEvidence.queryScopeId)) {
    return blocked("BLOCKED_SOURCE_EVIDENCE_BINDING_INVALID");
  }

  const missingSourceAttestations = SOURCE_FLAGS.filter((field) => attestations[field] !== true);
  if (missingSourceAttestations.length) {
    return blocked("BLOCKED_SOURCE_OR_RECONCILIATION_ATTESTATION_MISSING", {
      missingAttestations: missingSourceAttestations,
    });
  }
  if (!validUtc(attestations.sourceAttestedAtUtc) ||
      !exactText(attestations.sourceAttestorId) ||
      !exactDigest(attestations.sourceAttestationDigest) ||
      !validUtc(attestations.historyCompletenessAttestedAtUtc) ||
      !exactText(attestations.historyCompletenessAttestorId) ||
      !exactDigest(attestations.historyCompletenessAttestationDigest) ||
      !validUtc(attestations.timeBasisAttestedAtUtc) ||
      !exactText(attestations.timeBasisAttestorId) ||
      !exactDigest(attestations.timeBasisAttestationDigest) ||
      !validUtc(attestations.positionReconciledAtUtc) ||
      !exactText(attestations.positionReconcilerId) ||
      !exactDigest(attestations.positionReconciliationDigest)) {
    return blocked("BLOCKED_SOURCE_ATTESTATION_PROVENANCE_INVALID");
  }
  if (attestations.sourceSnapshotId !== sourceEvidence.snapshotId ||
      attestations.sourceSnapshotDigest !== sourceEvidence.snapshotDigest ||
      attestations.accountFingerprint !== sourceEvidence.accountFingerprint ||
      attestations.accountServerNamespace !== sourceEvidence.accountServerNamespace ||
      attestations.symbol !== sourceEvidence.symbol ||
      attestations.queryScopeId !== sourceEvidence.queryScopeId) {
    return blocked("BLOCKED_ATTESTATION_SCOPE_MISMATCH");
  }
  if (!exactText(reportModel.periodLabel) ||
      !exactText(reportModel.periodTimeTehran) ||
      !/^(0|[1-9]\d*)$/.test(reportModel.closedPositions ?? "") ||
      typeof reportModel.grossProfitBeforeCommission !== "string" ||
      !/^-?\d+(?:\.\d+)?$/.test(reportModel.grossProfitBeforeCommission) ||
      reportModel.grossProfitBasis !== "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES" ||
      !/^[A-Z]{3}$/.test(reportModel.profitCurrency ?? "") ||
      reportModel.profitCurrency !== attestations.accountCurrency ||
      candidate.content.reportModelDigest !== digest(reportModel) ||
      candidate.content.sourceSnapshotId !== sourceEvidence.snapshotId ||
      candidate.content.sourceSnapshotDigest !== sourceEvidence.snapshotDigest ||
      candidate.content.priorReportId !== priorReport.reportId ||
      candidate.content.priorReportDigest !== priorReport.reportDigest) {
    return blocked("BLOCKED_REPORT_MODEL_OR_LINEAGE_INVALID");
  }

  const validationBinding = {
    candidateId: candidate.reportId,
    candidateContentDigest: candidate.contentDigest,
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    decisionDigest: reviewApproval.decisionDigest,
    reviewerAttestationDigest: reviewApproval.reviewerAttestationDigest,
    sourceSnapshotId: sourceEvidence.snapshotId,
    sourceSnapshotDigest: sourceEvidence.snapshotDigest,
    sourceAttestationDigest: attestations.sourceAttestationDigest,
    historyCompletenessAttestationDigest: attestations.historyCompletenessAttestationDigest,
    timeBasisAttestationDigest: attestations.timeBasisAttestationDigest,
    positionReconciliationDigest: attestations.positionReconciliationDigest,
    reportModelDigest: digest(reportModel),
  };
  return {
    state: "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE",
    candidateValidated: true,
    publicationReady: false,
    mayPublish: false,
    maySupersedePriorReport: false,
    candidateId: candidate.reportId,
    candidateContentDigest: candidate.contentDigest,
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    validationDigest: digest(validationBinding),
    sourceCompletenessAttested: true,
    timestampBasisVerified: true,
    positionReconciliationComplete: true,
    blockers: [
      "PUBLICATION_INTEGRATION_NOT_EVALUATED",
      "CHANNEL_PERMISSION_AND_DELIVERY_EVIDENCE_NOT_EVALUATED",
      "VALIDATED_CANDIDATE_IS_NOT_A_PUBLISHED_REPORT",
    ],
  };
}

/**
 * Separate publication-readiness gate. A positive result is eligibility only;
 * this function never sends, publishes, or supersedes a report.
 */
export function evaluateGoldReportRevisionPublication({ validation, publicationEvidence } = {}) {
  if (!isRecord(validation) ||
      validation.state !== "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE" ||
      validation.candidateValidated !== true ||
      validation.mayPublish !== false ||
      !exactDigest(validation.validationDigest) ||
      !isRecord(publicationEvidence)) {
    return blocked("BLOCKED_CANDIDATE_VALIDATION_REQUIRED");
  }
  const missing = PUBLICATION_FLAGS.filter((field) => publicationEvidence[field] !== true);
  if (missing.length) {
    return blocked("BLOCKED_PUBLICATION_CONTROLS_MISSING", { missingControls: missing });
  }
  if (!exactDigest(publicationEvidence.outboxIntegrationTestDigest) ||
      !exactDigest(publicationEvidence.channelPermissionEvidenceDigest) ||
      !exactDigest(publicationEvidence.telegramDeliveryContractTestDigest) ||
      !validUtc(publicationEvidence.verifiedAtUtc) ||
      !exactText(publicationEvidence.verifierId) ||
      publicationEvidence.candidateId !== validation.candidateId ||
      publicationEvidence.validationDigest !== validation.validationDigest) {
    return blocked("BLOCKED_PUBLICATION_EVIDENCE_INVALID_OR_UNBOUND");
  }
  return {
    state: "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION",
    candidateValidated: true,
    publicationReady: true,
    mayPublish: false,
    maySupersedePriorReport: false,
    candidateId: validation.candidateId,
    validationDigest: validation.validationDigest,
    publicationEvidenceDigest: digest(publicationEvidence),
    blockers: [
      "ELIGIBILITY_IS_NOT_PUBLICATION_AUTHORIZATION",
      "PUBLICATION_ACTION_REQUIRES_SEPARATE_EXPLICIT_AUTHORIZATION",
      "PRIOR_REPORT_SUPERSESSION_REQUIRES_POST_PUBLICATION_EVIDENCE",
    ],
  };
}
