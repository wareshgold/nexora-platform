import test from "node:test";
import assert from "node:assert/strict";
import { resolveBestSignalOutcomes } from "../../src/signals/signal-best-outcome-resolver.mjs";

function event(signalId, kind, resultPips, extra = {}) {
  return {
    signalId,
    status: "VERIFIED",
    kind,
    resultPips,
    pipConventionId: "synthetic-xauusd-pip-v1",
    evidenceRefs: [`synthetic:${signalId}:${kind}:${resultPips}`],
    ...(kind === "RR_REACHED" ? { rrLevel: 1 } : {}),
    ...extra,
  };
}

test("each signal independently keeps its highest RR even when events interleave", () => {
  const results = resolveBestSignalOutcomes([
    event("3000", "FAVORABLE_EXCURSION", 10),
    event("3001", "STOP_LOSS_REACHED", -22),
    event("3000", "RR_REACHED", 35, { rrLevel: 1 }),
    event("3000", "RR_REACHED", 120, { rrLevel: 4 }),
    event("3000", "STOP_LOSS_REACHED", -48),
  ]);
  const first = results.find((item) => item.signalId === "3000");
  const second = results.find((item) => item.signalId === "3001");

  assert.equal(first.status, "VERIFIED");
  assert.equal(first.kind, "RR_REACHED");
  assert.equal(first.highestRrReached, 4);
  assert.equal(first.resultPips, 120);
  assert.equal(first.ignoredLaterStopLoss, true);

  assert.equal(second.status, "VERIFIED");
  assert.equal(second.kind, "LOSS");
  assert.equal(second.resultPips, -22);
});

test("a later stop loss never downgrades an already verified RR1 or RR4", () => {
  for (const rrLevel of [1, 4]) {
    const result = resolveBestSignalOutcomes([
      event("sig", "RR_REACHED", rrLevel * 25, { rrLevel }),
      event("sig", "STOP_LOSS_REACHED", -40),
    ])[0];
    assert.equal(result.highestRrReached, rrLevel);
    assert.equal(result.kind, "RR_REACHED");
  }
});

test("higher RR wins over lower RR regardless of arrival order", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "RR_REACHED", 100, { rrLevel: 4 }),
    event("sig", "RR_REACHED", 25, { rrLevel: 1 }),
    event("sig", "RR_REACHED", 50, { rrLevel: 2 }),
  ])[0];
  assert.equal(result.highestRrReached, 4);
  assert.equal(result.resultPips, 100);
});

test("interim favorable excursion is not treated as final result", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "FAVORABLE_EXCURSION", 10),
  ])[0];
  assert.equal(result.status, "UNCLASSIFIED");
});

test("a verified stop loss is recorded when no RR milestone was reached", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "STOP_LOSS_REACHED", -39),
  ])[0];
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.kind, "LOSS");
  assert.equal(result.resultPips, -39);
});

test("conflicting evidence for the same highest RR is quarantined", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "RR_REACHED", 80, { rrLevel: 3 }),
    event("sig", "RR_REACHED", 82, { rrLevel: 3 }),
  ])[0];
  assert.equal(result.status, "AMBIGUOUS");
});

test("unverified milestones cannot set the best outcome", () => {
  const item = event("sig", "RR_REACHED", 100, { rrLevel: 4, status: "UNVERIFIED" });
  const result = resolveBestSignalOutcomes([item])[0];
  assert.equal(result.status, "UNCLASSIFIED");
});

test("risk free result outranks a later stop loss", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "TRAIL_UPDATE", 0),
    event("sig", "STOP_LOSS_REACHED", -30),
  ])[0];
  assert.equal(result.status, "VERIFIED");
  assert.equal(result.kind, "RISK_FREE");
  assert.equal(result.resultPips, 0);
  assert.equal(result.highestRrReached, null);
  assert.equal(result.ignoredLaterStopLoss, true);
});

test("a reached target outranks risk free", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "RISK_FREE_FINAL_EXIT", 4),
    event("sig", "RR_REACHED", 25, { rrLevel: 1 }),
    event("sig", "TRAIL_UPDATE", 2),
  ])[0];
  assert.equal(result.kind, "RR_REACHED");
  assert.equal(result.highestRrReached, 1);
  assert.equal(result.resultPips, 25);
});

test("a risk-free event with negative pips is not a risk-free result", () => {
  const alone = resolveBestSignalOutcomes([event("sig", "TRAIL_UPDATE", -6)])[0];
  assert.equal(alone.status, "UNCLASSIFIED");

  const withLoss = resolveBestSignalOutcomes([
    event("sig", "TRAIL_UPDATE", -6),
    event("sig", "STOP_LOSS_REACHED", -18),
  ])[0];
  assert.equal(withLoss.kind, "LOSS");
  assert.equal(withLoss.resultPips, -18);
});

test("conflicting risk free evidence is quarantined", () => {
  const result = resolveBestSignalOutcomes([
    event("sig", "TRAIL_UPDATE", 0),
    event("sig", "TRAILING_EXIT", 3),
  ])[0];
  assert.equal(result.status, "AMBIGUOUS");
  assert.equal(result.reason, "CONFLICTING_RISK_FREE_EVIDENCE");
});

test("signals without a valid identity are excluded rather than merged", () => {
  const result = resolveBestSignalOutcomes([
    event("", "RR_REACHED", 100, { rrLevel: 4 }),
    event("sig-2", "STOP_LOSS_REACHED", -10),
  ]);
  assert.deepEqual(result.map((item) => item.signalId), ["sig-2"]);
});
