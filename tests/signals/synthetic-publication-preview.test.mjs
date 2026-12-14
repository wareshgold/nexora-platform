import test from "node:test";
import assert from "node:assert/strict";
import { buildSyntheticSignalPublicationPreview } from "../../src/signals/synthetic-publication-preview.mjs";

const event = (overrides) => ({
  dataClass: "SYNTHETIC",
  signalId: "3000",
  status: "VERIFIED",
  pipConventionId: "SYNTHETIC_PIP_V1",
  evidenceRefs: ["synthetic:evidence:1"],
  occurredAtUtc: "2026-12-09T10:00:00.000Z",
  eventId: "event-1",
  ...overrides,
});

test("preview labels synthetic data and independently resolves interleaved signal histories", () => {
  const preview = buildSyntheticSignalPublicationPreview([
    event({ eventId: "s3000-rr1", signalId: "3000", kind: "RR_REACHED", rrLevel: 1, resultPips: 10 }),
    event({ eventId: "s3001-sl", signalId: "3001", kind: "STOP_LOSS_REACHED", resultPips: -25 }),
    event({ eventId: "s3000-rr4", signalId: "3000", kind: "RR_REACHED", rrLevel: 4, resultPips: 45, occurredAtUtc: "2026-12-09T10:04:00.000Z" }),
    event({ eventId: "s3000-later-sl", signalId: "3000", kind: "STOP_LOSS_REACHED", resultPips: -20, occurredAtUtc: "2026-12-09T10:08:00.000Z" }),
    event({ eventId: "s3002-excursion", signalId: "3002", kind: "FAVORABLE_EXCURSION", resultPips: 10 }),
  ]);

  assert.equal(preview.dataClass, "SYNTHETIC");
  assert.equal(preview.mode, "PREVIEW_ONLY_NO_DELIVERY");
  assert.deepEqual(preview.summary, {
    vipIncluded: 3,
    dailyReportIncluded: 3,
    publicIndividualEligible: 1,
    quarantined: 0,
    unclassified: 1,
    ambiguous: 0,
  });
  const s3000 = preview.signals.find((item) => item.signalId === "3000");
  assert.equal(s3000.bestOutcome.highestRrReached, 4);
  assert.equal(s3000.bestOutcome.resultPips, 45);
  assert.equal(s3000.bestOutcome.ignoredLaterStopLoss, true);
  assert.equal(s3000.publication.outcome.postRrStopLossObservationIgnored, true);
  assert.equal(s3000.publication.publicIndividual.eligible, true);
  const s3001 = preview.signals.find((item) => item.signalId === "3001");
  assert.equal(s3001.bestOutcome.kind, "LOSS");
  assert.equal(s3001.publication.publicIndividual.eligible, false);
  assert.equal(s3001.publication.publicIndividual.reason, "NO_TARGET_REACHED_STOP_LOSS");
  const s3002 = preview.signals.find((item) => item.signalId === "3002");
  assert.equal(s3002.bestOutcome.status, "UNCLASSIFIED");
  assert.equal(s3002.publication.quarantine, false);
});

test("preview is deterministic regardless of input event order", () => {
  const rows = [
    event({ eventId: "rr1", kind: "RR_REACHED", rrLevel: 1, resultPips: 12 }),
    event({ eventId: "rr3", kind: "RR_REACHED", rrLevel: 3, resultPips: 32, occurredAtUtc: "2026-12-09T10:03:00.000Z" }),
  ];
  assert.deepEqual(buildSyntheticSignalPublicationPreview(rows), buildSyntheticSignalPublicationPreview([...rows].reverse()));
});

test("preview rejects any event not explicitly classified as synthetic", () => {
  assert.throws(() => buildSyntheticSignalPublicationPreview([
    event({ dataClass: "LIVE" }),
  ]), /SYNTHETIC events only/);
});

test("preview retains every identified signal in VIP and daily report, including large losses", () => {
  const preview = buildSyntheticSignalPublicationPreview([
    event({ signalId: "loss-1", kind: "STOP_LOSS_REACHED", resultPips: -85 }),
  ]);
  const row = preview.signals[0];
  assert.equal(row.publication.vip.eligible, true);
  assert.equal(row.publication.publicDailyReport.include, true);
  assert.equal(row.publication.publicIndividual.eligible, false);
  assert.equal(row.publication.publicIndividual.reason, "NO_TARGET_REACHED_STOP_LOSS");
});
