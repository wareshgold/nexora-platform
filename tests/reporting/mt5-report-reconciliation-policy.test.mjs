import test from "node:test";
import assert from "node:assert/strict";
import {
  decideMt5ReportReconciliation,
  authorizeMt5ReportRebuild,
  appendMt5ReportReconciliationEvent,
} from "../../src/reporting/mt5-report-reconciliation-policy.mjs";

const sha = (char) => char.repeat(64);
const priorReport = {
  reportId: "report-2026-12-07",
  reportDigest: sha("a"),
  publicationStatus: "CURRENT_AT_PUBLICATION",
};
const comparison = (classification = "ADDITIONS_OBSERVED") => ({
  state: "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED",
  classification,
  previousSnapshotId: "snapshot-1",
  currentSnapshotId: "snapshot-2",
  previousSnapshotDigest: sha("b"),
  currentSnapshotDigest: sha("c"),
  historySnapshotComplete: false,
  timestampBasisVerified: false,
});
const decision = (c = comparison()) =>
  decideMt5ReportReconciliation({ comparison: c, priorReport });

test("unchanged observed population creates no report revision and preserves current report", () => {
  const result = decision(comparison("UNCHANGED_OBSERVED_POPULATION"));
  assert.equal(result.state, "NO_CHANGE_OBSERVED");
  assert.equal(result.action, "NO_NEW_REPORT_REVISION");
  assert.equal(result.priorReportStatusAfterDecision, "CURRENT_AT_PUBLICATION");
  assert.equal(result.mayPublish, false);
  assert.equal(result.maySupersedePriorReport, false);
});

for (const classification of [
  "ADDITIONS_OBSERVED", "REMOVALS_OBSERVED",
  "PAYLOAD_CHANGES_OBSERVED", "MIXED_CHANGES_OBSERVED",
]) {
  test(classification + " requires review and does not supersede prior report", () => {
    const result = decision(comparison(classification));
    assert.equal(result.state, "REVIEW_REQUIRED");
    assert.equal(result.priorReportStatusAfterDecision, "UNDER_REVIEW");
    assert.equal(result.mayPublish, false);
    assert.equal(result.maySupersedePriorReport, false);
    assert.equal(result.sourceCompletenessAttested, false);
  });
}

test("invalid or completeness-promoted comparisons are blocked", () => {
  const invalid = comparison();
  invalid.historySnapshotComplete = true;
  assert.equal(decision(invalid).state, "BLOCKED_COMPARISON_NOT_POLICY_ELIGIBLE");
  assert.equal(decideMt5ReportReconciliation({
    comparison: comparison(), priorReport: { ...priorReport, reportDigest: "bad" },
  }).state, "BLOCKED_PRIOR_REPORT_NOT_CURRENT_OR_UNBOUND");
});

test("rebuild authorization requires reviewer approval bound to every source and report digest", () => {
  const c = comparison();
  const d = decision(c);
  const base = {
    status: "APPROVED_FOR_REBUILD", reviewerId: "owner-reviewer",
    reviewedAtUtc: "2026-12-08T12:00:00Z",
    reason: "Reviewed source-side correction evidence",
    decisionDigest: d.decisionDigest,
    priorReportId: priorReport.reportId,
    priorReportDigest: priorReport.reportDigest,
    previousSnapshotId: c.previousSnapshotId,
    currentSnapshotId: c.currentSnapshotId,
    previousSnapshotDigest: c.previousSnapshotDigest,
    currentSnapshotDigest: c.currentSnapshotDigest,
  };
  const approved = authorizeMt5ReportRebuild({
    comparison: c, priorReport, decision: d, reviewerAttestation: base,
  });
  assert.equal(approved.state, "REBUILD_PREPARATION_AUTHORIZED");
  assert.equal(approved.action, "CREATE_NEW_UNPUBLISHED_REPORT_CANDIDATE");
  assert.equal(approved.supersedesReportId, null);
  assert.equal(approved.mayPublish, false);
  assert.equal(approved.maySupersedePriorReport, false);
  assert.equal(approved.sourceCompletenessAttested, false);
  assert.equal(authorizeMt5ReportRebuild({
    comparison: c, priorReport, decision: d,
    reviewerAttestation: { ...base, currentSnapshotDigest: sha("d") },
  }).state, "BLOCKED_REVIEW_ATTESTATION_MISSING_OR_STALE");
});

test("missing approval, stale decision, or wrong report binding cannot authorize rebuild", () => {
  const c = comparison(), d = decision(c);
  assert.equal(authorizeMt5ReportRebuild({
    comparison: c, priorReport, decision: d,
  }).state, "BLOCKED_REVIEW_ATTESTATION_MISSING_OR_STALE");
  assert.equal(authorizeMt5ReportRebuild({
    comparison: c, priorReport, decision: { ...d, decisionDigest: sha("f") },
    reviewerAttestation: {},
  }).state, "BLOCKED_REBUILD_DECISION_BINDING_MISMATCH");
});

test("append-only ledger creates deterministic hash-linked events without mutating input", () => {
  const firstEvent = {
    eventId: "event-1", type: "REPORT_MARKED_UNDER_REVIEW",
    occurredAtUtc: "2026-12-08T12:00:00Z",
    payload: { reportId: priorReport.reportId, decisionDigest: decision().decisionDigest },
  };
  const first = appendMt5ReportReconciliationEvent({ ledger: [], event: firstEvent });
  assert.equal(first.state, "APPENDED_IN_MEMORY");
  assert.equal(first.ledger[0].sequence, 1);
  assert.equal(first.ledger[0].previousEventDigest, null);
  assert.equal(appendMt5ReportReconciliationEvent({ ledger: [], event: firstEvent }).appendedEventDigest,
    first.appendedEventDigest);

  const secondEvent = {
    eventId: "event-2", type: "REPORT_REBUILD_AUTHORIZED",
    occurredAtUtc: "2026-12-08T12:01:00Z",
    payload: { reportId: priorReport.reportId },
  };
  const second = appendMt5ReportReconciliationEvent({ ledger: first.ledger, event: secondEvent });
  assert.equal(second.state, "APPENDED_IN_MEMORY");
  assert.equal(second.ledger[1].sequence, 2);
  assert.equal(second.ledger[1].previousEventDigest, first.ledger[0].eventDigest);
  assert.equal(first.ledger.length, 1);
});

test("duplicate IDs, reversed event time, and tampered prior ledger are blocked", () => {
  const event = {
    eventId: "event-1", type: "REPORT_MARKED_UNDER_REVIEW",
    occurredAtUtc: "2026-12-08T12:00:00Z", payload: {},
  };
  const first = appendMt5ReportReconciliationEvent({ ledger: [], event });
  assert.equal(appendMt5ReportReconciliationEvent({
    ledger: first.ledger, event,
  }).state, "BLOCKED_DUPLICATE_EVENT_ID");
  assert.equal(appendMt5ReportReconciliationEvent({
    ledger: first.ledger,
    event: { ...event, eventId: "event-2", occurredAtUtc: "2026-12-08T11:00:00Z" },
  }).state, "BLOCKED_LEDGER_EVENT_TIME_REVERSED");
  const tampered = [{ ...first.ledger[0], payload: { changed: true } }];
  assert.equal(appendMt5ReportReconciliationEvent({
    ledger: tampered,
    event: { ...event, eventId: "event-2", occurredAtUtc: "2026-12-08T12:01:00Z" },
  }).state, "BLOCKED_EXISTING_LEDGER_DIGEST_MISMATCH");
});
