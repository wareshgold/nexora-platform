import { createHash } from "node:crypto";

const SHA256 = /^[a-f0-9]{64}$/;
const CHANGE_CLASSES = new Set([
  "ADDITIONS_OBSERVED",
  "REMOVALS_OBSERVED",
  "PAYLOAD_CHANGES_OBSERVED",
  "MIXED_CHANGES_OBSERVED",
]);
const UNCHANGED = "UNCHANGED_OBSERVED_POPULATION";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  return JSON.stringify(value);
}
function digest(value) {
  return createHash("sha256").update(stableJson(value), "utf8").digest("hex");
}
function blocked(code) {
  return { state: code, blockers: [code], mayPublish: false, maySupersedePriorReport: false };
}
function validReport(report) {
  return isRecord(report) &&
    typeof report.reportId === "string" && report.reportId.length > 0 &&
    typeof report.reportDigest === "string" && SHA256.test(report.reportDigest) &&
    report.publicationStatus === "CURRENT_AT_PUBLICATION";
}
function validComparison(comparison) {
  return isRecord(comparison) &&
    comparison.state === "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED" &&
    typeof comparison.previousSnapshotId === "string" &&
    typeof comparison.currentSnapshotId === "string" &&
    comparison.previousSnapshotId !== comparison.currentSnapshotId &&
    SHA256.test(comparison.previousSnapshotDigest) &&
    SHA256.test(comparison.currentSnapshotDigest) &&
    (comparison.classification === UNCHANGED || CHANGE_CLASSES.has(comparison.classification)) &&
    comparison.historySnapshotComplete === false &&
    comparison.timestampBasisVerified === false;
}

/**
 * Deterministic policy only. It never mutates a report or creates a source
 * attestation. A changed observed population places the published report
 * under review; it is not superseded until a separately published revision
 * has durable publication evidence.
 */
export function decideMt5ReportReconciliation({ comparison, priorReport } = {}) {
  if (!validComparison(comparison)) return blocked("BLOCKED_COMPARISON_NOT_POLICY_ELIGIBLE");
  if (!validReport(priorReport)) return blocked("BLOCKED_PRIOR_REPORT_NOT_CURRENT_OR_UNBOUND");

  const binding = {
    comparisonState: comparison.state,
    comparisonClassification: comparison.classification,
    previousSnapshotId: comparison.previousSnapshotId,
    currentSnapshotId: comparison.currentSnapshotId,
    previousSnapshotDigest: comparison.previousSnapshotDigest,
    currentSnapshotDigest: comparison.currentSnapshotDigest,
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
  };
  const decisionDigest = digest(binding);

  if (comparison.classification === UNCHANGED) {
    return {
      state: "NO_CHANGE_OBSERVED",
      action: "NO_NEW_REPORT_REVISION",
      priorReportId: priorReport.reportId,
      priorReportDigest: priorReport.reportDigest,
      priorReportStatusAfterDecision: "CURRENT_AT_PUBLICATION",
      decisionDigest,
      mayPublish: false,
      maySupersedePriorReport: false,
      sourceCompletenessAttested: false,
      timestampBasisVerified: false,
      blockers: ["REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS"],
    };
  }

  return {
    state: "REVIEW_REQUIRED",
    action: "HOLD_REPORT_AND_REQUEST_SOURCE_REVIEW",
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    priorReportStatusAfterDecision: "UNDER_REVIEW",
    observedChangeClass: comparison.classification,
    decisionDigest,
    mayPublish: false,
    maySupersedePriorReport: false,
    sourceCompletenessAttested: false,
    timestampBasisVerified: false,
    blockers: [
      "SOURCE_CHANGE_REQUIRES_EXPLICIT_OWNER_REVIEW",
      "NO_AUTOMATIC_SOURCE_CORRECTION_ACCEPTANCE",
      "NO_REPORT_REVISION_UNTIL_SEPARATELY_AUTHORIZED",
      "REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS",
    ],
  };
}

/**
 * Validate an independently supplied reviewer approval against the exact
 * report + comparison evidence. This authorizes only preparation of a new
 * candidate; it does not attest history completeness or publish anything.
 */
export function authorizeMt5ReportRebuild({ comparison, priorReport, decision, reviewerAttestation } = {}) {
  const expected = decideMt5ReportReconciliation({ comparison, priorReport });
  if (expected.state !== "REVIEW_REQUIRED" ||
      !isRecord(decision) ||
      decision.state !== expected.state ||
      decision.decisionDigest !== expected.decisionDigest) {
    return blocked("BLOCKED_REBUILD_DECISION_BINDING_MISMATCH");
  }
  if (!isRecord(reviewerAttestation) ||
      reviewerAttestation.status !== "APPROVED_FOR_REBUILD" ||
      typeof reviewerAttestation.reviewerId !== "string" || !reviewerAttestation.reviewerId.trim() ||
      typeof reviewerAttestation.reviewedAtUtc !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(reviewerAttestation.reviewedAtUtc) ||
      !Number.isFinite(Date.parse(reviewerAttestation.reviewedAtUtc)) ||
      reviewerAttestation.decisionDigest !== expected.decisionDigest ||
      reviewerAttestation.priorReportId !== priorReport.reportId ||
      reviewerAttestation.priorReportDigest !== priorReport.reportDigest ||
      reviewerAttestation.previousSnapshotId !== comparison.previousSnapshotId ||
      reviewerAttestation.currentSnapshotId !== comparison.currentSnapshotId ||
      reviewerAttestation.previousSnapshotDigest !== comparison.previousSnapshotDigest ||
      reviewerAttestation.currentSnapshotDigest !== comparison.currentSnapshotDigest ||
      typeof reviewerAttestation.reason !== "string" || !reviewerAttestation.reason.trim()) {
    return blocked("BLOCKED_REVIEW_ATTESTATION_MISSING_OR_STALE");
  }
  return {
    state: "REBUILD_PREPARATION_AUTHORIZED",
    action: "CREATE_NEW_UNPUBLISHED_REPORT_CANDIDATE",
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    supersedesReportId: null,
    mayPublish: false,
    maySupersedePriorReport: false,
    sourceCompletenessAttested: false,
    timestampBasisVerified: false,
    reviewerAttestationDigest: digest(reviewerAttestation),
    decisionDigest: expected.decisionDigest,
    blockers: [
      "NEW_REPORT_REQUIRES_SEPARATE_VALIDATION_AND_PUBLICATION_EVIDENCE",
      "PRIOR_REPORT_REMAINS_UNDER_REVIEW_NOT_SUPERSEDED",
      "REVIEWER_APPROVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS",
    ],
  };
}

/**
 * Append one deterministic event to an in-memory append-only evidence chain.
 * Existing entries are copied, never edited. Duplicate event IDs are rejected.
 */
export function appendMt5ReportReconciliationEvent({ ledger = [], event } = {}) {
  if (!Array.isArray(ledger) || !isRecord(event) ||
      typeof event.eventId !== "string" || !event.eventId.trim() ||
      typeof event.type !== "string" || !event.type.trim() ||
      typeof event.occurredAtUtc !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(event.occurredAtUtc) ||
      !Number.isFinite(Date.parse(event.occurredAtUtc)) ||
      !isRecord(event.payload)) {
    return blocked("BLOCKED_LEDGER_EVENT_INVALID");
  }
  if (ledger.some((item) => item?.eventId === event.eventId)) {
    return blocked("BLOCKED_DUPLICATE_EVENT_ID");
  }
  for (let index = 0; index < ledger.length; index += 1) {
    const item = ledger[index];
    if (!isRecord(item) || item.sequence !== index + 1 ||
        item.previousEventDigest !== (index === 0 ? null : ledger[index - 1].eventDigest) ||
        !SHA256.test(item.eventDigest)) {
      return blocked("BLOCKED_EXISTING_LEDGER_CHAIN_INVALID");
    }
    const { eventDigest, ...body } = item;
    if (digest(body) !== eventDigest) return blocked("BLOCKED_EXISTING_LEDGER_DIGEST_MISMATCH");
  }
  const occurredAt = Date.parse(event.occurredAtUtc);
  if (ledger.length && occurredAt < Date.parse(ledger[ledger.length - 1].occurredAtUtc)) {
    return blocked("BLOCKED_LEDGER_EVENT_TIME_REVERSED");
  }
  const body = {
    sequence: ledger.length + 1,
    eventId: event.eventId,
    type: event.type,
    occurredAtUtc: event.occurredAtUtc,
    previousEventDigest: ledger.length ? ledger[ledger.length - 1].eventDigest : null,
    payload: event.payload,
  };
  const entry = { ...body, eventDigest: digest(body) };
  return { state: "APPENDED_IN_MEMORY", ledger: [...ledger, entry], appendedEventDigest: entry.eventDigest };
}
