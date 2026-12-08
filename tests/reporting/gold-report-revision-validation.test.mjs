import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { decideMt5ReportReconciliation, authorizeMt5ReportRebuild } from "../../src/reporting/mt5-report-reconciliation-policy.mjs";
import {
  validateGoldReportRevisionCandidate,
  evaluateGoldReportRevisionPublication,
} from "../../src/reporting/gold-report-revision-validation.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const digestObject = (value) => {
  const stable = (item) => Array.isArray(item) ? "[" + item.map(stable).join(",") + "]" :
    item && typeof item === "object" ? "{" + Object.keys(item).sort().map((key) =>
      JSON.stringify(key) + ":" + stable(item[key])).join(",") + "}" : JSON.stringify(item);
  return hash(stable(value));
};
function fixture() {
  const priorReport = {
    reportId: "report-prior-01", reportDigest: "a".repeat(64),
    publicationStatus: "CURRENT_AT_PUBLICATION", reviewStatus: "UNDER_REVIEW",
  };
  const comparison = {
    state: "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED",
    classification: "PAYLOAD_CHANGES_OBSERVED",
    previousSnapshotId: "snapshot-old", currentSnapshotId: "snapshot-new",
    previousSnapshotDigest: "b".repeat(64), currentSnapshotDigest: "c".repeat(64),
    historySnapshotComplete: false, timestampBasisVerified: false,
  };
  const decision = decideMt5ReportReconciliation({ comparison, priorReport });
  const reviewerAttestation = {
    status: "APPROVED_FOR_REBUILD", reviewerId: "owner-reviewer",
    reviewedAtUtc: "2026-12-08T09:59:00Z",
    reason: "Synthetic source correction review",
    decisionDigest: decision.decisionDigest,
    priorReportId: priorReport.reportId, priorReportDigest: priorReport.reportDigest,
    previousSnapshotId: comparison.previousSnapshotId,
    currentSnapshotId: comparison.currentSnapshotId,
    previousSnapshotDigest: comparison.previousSnapshotDigest,
    currentSnapshotDigest: comparison.currentSnapshotDigest,
  };
  const reviewApproval = authorizeMt5ReportRebuild({
    comparison, priorReport, decision, reviewerAttestation,
  });
  const sourceEvidence = {
    snapshotId: comparison.currentSnapshotId,
    snapshotDigest: comparison.currentSnapshotDigest,
    accountServerNamespace: "OtetGroup-MT5",
    accountFingerprint: "sha256:" + "f".repeat(64),
    symbol: "XAUUSD.ecn", queryScopeId: "scope-2026-12-08",
  };
  const attestations = {
    sourceAttestationVerified: true,
    historySnapshotComplete: true,
    historyTimeBasisVerified: true,
    positionReconciliationComplete: true,
    sourceAttestedAtUtc: "2026-12-08T10:00:00Z",
    sourceAttestorId: "source-reviewer",
    sourceAttestationDigest: "1".repeat(64),
    historyCompletenessAttestedAtUtc: "2026-12-08T10:01:00Z",
    historyCompletenessAttestorId: "history-reviewer",
    historyCompletenessAttestationDigest: "2".repeat(64),
    timeBasisAttestedAtUtc: "2026-12-08T10:02:00Z",
    timeBasisAttestorId: "time-reviewer",
    timeBasisAttestationDigest: "3".repeat(64),
    positionReconciledAtUtc: "2026-12-08T10:03:00Z",
    positionReconcilerId: "position-reviewer",
    positionReconciliationDigest: "4".repeat(64),
    sourceSnapshotId: sourceEvidence.snapshotId,
    sourceSnapshotDigest: sourceEvidence.snapshotDigest,
    accountFingerprint: sourceEvidence.accountFingerprint,
    accountServerNamespace: sourceEvidence.accountServerNamespace,
    symbol: sourceEvidence.symbol,
    queryScopeId: sourceEvidence.queryScopeId,
    accountCurrency: "USD",
  };
  const reportModel = {
    periodLabel: "2026-12-07",
    periodTimeTehran: "Asia/Tehran · full calendar day",
    closedPositions: "2",
    grossProfitBeforeCommission: "12.5",
    grossProfitBasis: "MT5_DEAL_PROFIT_ONLY_EXCLUDES_COMMISSION_SWAP_AND_FEES",
    profitCurrency: "USD",
  };
  const content = {
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    sourceSnapshotId: sourceEvidence.snapshotId,
    sourceSnapshotDigest: sourceEvidence.snapshotDigest,
    reportModelDigest: digestObject(reportModel),
  };
  const candidate = {
    reportId: "report-revision-02",
    supersedesReportId: null,
    publicationStatus: "UNPUBLISHED_CANDIDATE",
    createdAtUtc: "2026-12-08T10:05:00Z",
    content,
    contentDigest: digestObject(content),
  };
  return { priorReport, comparison, decision, reviewerAttestation, reviewApproval, sourceEvidence, attestations, reportModel, candidate };
}
function validate(input = fixture()) {
  return validateGoldReportRevisionCandidate(input);
}

test("complete independently attested candidate validates but cannot publish or supersede", () => {
  const result = validate();
  assert.equal(result.state, "REVISION_CANDIDATE_VALIDATED_NOT_PUBLISHABLE");
  assert.equal(result.candidateValidated, true);
  assert.equal(result.publicationReady, false);
  assert.equal(result.mayPublish, false);
  assert.equal(result.maySupersedePriorReport, false);
});

test("missing each source/completeness/time/reconciliation attestation blocks", () => {
  for (const field of [
    "sourceAttestationVerified", "historySnapshotComplete",
    "historyTimeBasisVerified", "positionReconciliationComplete",
  ]) {
    const input = fixture();
    input.attestations[field] = false;
    const result = validate(input);
    assert.equal(result.state, "BLOCKED_SOURCE_OR_RECONCILIATION_ATTESTATION_MISSING");
    assert.ok(result.missingAttestations.includes(field));
  }
});

test("reviewer approval alone cannot replace independent source attestations", () => {
  const input = fixture();
  input.attestations.historySnapshotComplete = false;
  assert.equal(validate(input).candidateValidated, false);
});

test("stale comparison, mismatched source snapshot, or wrong account scope blocks", () => {
  const input = fixture();
  input.comparison.currentSnapshotDigest = "9".repeat(64);
  assert.equal(validate(input).state, "BLOCKED_COMPARISON_REVIEW_BINDING_MISMATCH");
  const sourceMismatch = fixture();
  sourceMismatch.sourceEvidence.snapshotId = "other-snapshot";
  assert.equal(validate(sourceMismatch).state, "BLOCKED_SOURCE_EVIDENCE_BINDING_INVALID");
  const scopeMismatch = fixture();
  scopeMismatch.attestations.symbol = "EURUSD";
  assert.equal(validate(scopeMismatch).state, "BLOCKED_ATTESTATION_SCOPE_MISMATCH");
});

test("candidate must have new immutable identity, null supersession, and exact content digest", () => {
  const reused = fixture();
  reused.candidate.reportId = reused.priorReport.reportId;
  assert.equal(validate(reused).state, "BLOCKED_CANDIDATE_IDENTITY_OR_CONTENT_DIGEST_INVALID");
  const premature = fixture();
  premature.candidate.supersedesReportId = premature.priorReport.reportId;
  assert.equal(validate(premature).state, "BLOCKED_CANDIDATE_IDENTITY_OR_CONTENT_DIGEST_INVALID");
  const tampered = fixture();
  tampered.candidate.content.reportModelDigest = "0".repeat(64);
  assert.equal(validate(tampered).state, "BLOCKED_CANDIDATE_IDENTITY_OR_CONTENT_DIGEST_INVALID");
});

test("report model basis, currency, and lineage are validated without recalculating metrics", () => {
  const wrongBasis = fixture();
  wrongBasis.reportModel.grossProfitBasis = "NET_PROFIT";
  wrongBasis.candidate.content.reportModelDigest = digestObject(wrongBasis.reportModel);
  wrongBasis.candidate.contentDigest = digestObject(wrongBasis.candidate.content);
  assert.equal(validate(wrongBasis).state, "BLOCKED_REPORT_MODEL_OR_LINEAGE_INVALID");
  const wrongLineage = fixture();
  wrongLineage.candidate.content.priorReportId = "different";
  wrongLineage.candidate.contentDigest = digestObject(wrongLineage.candidate.content);
  assert.equal(validate(wrongLineage).state, "BLOCKED_REPORT_MODEL_OR_LINEAGE_INVALID");
});

test("publication gate requires candidate validation and all independent publication controls", () => {
  const validation = validate();
  assert.equal(evaluateGoldReportRevisionPublication({ validation }).state,
    "BLOCKED_CANDIDATE_VALIDATION_REQUIRED");
  const missing = evaluateGoldReportRevisionPublication({
    validation,
    publicationEvidence: { publicationIntegrationVerified: true },
  });
  assert.equal(missing.state, "BLOCKED_PUBLICATION_CONTROLS_MISSING");
  assert.deepEqual(missing.missingControls, [
    "channelPermissionsVerified", "telegramDeliveryContractVerified",
  ]);
});

test("publication eligibility remains distinct from permission to publish", () => {
  const validation = validate();
  const publicationEvidence = {
    publicationIntegrationVerified: true,
    channelPermissionsVerified: true,
    telegramDeliveryContractVerified: true,
    outboxIntegrationTestDigest: "5".repeat(64),
    channelPermissionEvidenceDigest: "6".repeat(64),
    telegramDeliveryContractTestDigest: "7".repeat(64),
    verifiedAtUtc: "2026-12-08T11:00:00Z",
    verifierId: "publication-reviewer",
    candidateId: validation.candidateId,
    validationDigest: validation.validationDigest,
  };
  const result = evaluateGoldReportRevisionPublication({ validation, publicationEvidence });
  assert.equal(result.state, "ELIGIBLE_FOR_SEPARATE_PUBLICATION_AUTHORIZATION");
  assert.equal(result.publicationReady, true);
  assert.equal(result.mayPublish, false);
  assert.equal(result.maySupersedePriorReport, false);
  const stale = evaluateGoldReportRevisionPublication({
    validation, publicationEvidence: { ...publicationEvidence, candidateId: "other" },
  });
  assert.equal(stale.state, "BLOCKED_PUBLICATION_EVIDENCE_INVALID_OR_UNBOUND");
});

test("prior report must remain under review and candidate must not claim publication", () => {
  const old = fixture();
  old.priorReport.reviewStatus = "CLOSED";
  assert.equal(validate(old).state, "BLOCKED_PRIOR_REPORT_NOT_UNDER_REVIEW");
  const published = fixture();
  published.candidate.publicationStatus = "PUBLISHED";
  assert.equal(validate(published).state, "BLOCKED_CANDIDATE_IDENTITY_OR_CONTENT_DIGEST_INVALID");
});
