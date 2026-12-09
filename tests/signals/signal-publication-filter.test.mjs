import test from "node:test";
import assert from "node:assert/strict";
import { evaluateSignalPublicationFilter } from "../../src/signals/signal-publication-filter.mjs";

function signal(kind, resultPips, extra = {}) {
  return {
    signalId: "synthetic-xauusd-signal-001",
    verifiedOutcome: {
      status: "VERIFIED",
      kind,
      resultPips,
      pipConventionId: "synthetic-approved-pip-convention-v1",
      evidenceRefs: ["synthetic:event:001"],
      ...(kind === "RR_REACHED" ? { highestRrReached: 1 } : {}),
      ...extra,
    },
  };
}

test("VIP retains every signal and daily public report retains every verified result", () => {
  for (const input of [
    signal("RR_REACHED", 31, { highestRrReached: 1 }),
    signal("LOSS", -55),
  ]) {
    const result = evaluateSignalPublicationFilter(input);
    assert.equal(result.vip.eligible, true);
    assert.equal(result.publicDailyReport.include, true);
    assert.equal(result.quarantine, false);
  }
});

test("public individual result includes profit strictly greater than 30 pips", () => {
  assert.equal(evaluateSignalPublicationFilter(signal("RR_REACHED", 30, { highestRrReached: 1 })).publicIndividual.eligible, false);
  assert.equal(evaluateSignalPublicationFilter(signal("RR_REACHED", 30.01, { highestRrReached: 1 })).publicIndividual.eligible, true);
});

test("public individual result includes loss magnitude strictly below 40 pips", () => {
  assert.equal(evaluateSignalPublicationFilter(signal("LOSS", -39.99)).publicIndividual.eligible, true);
  assert.equal(evaluateSignalPublicationFilter(signal("LOSS", -40)).publicIndividual.eligible, false);
  assert.equal(evaluateSignalPublicationFilter(signal("LOSS", -40.01)).publicIndividual.eligible, false);
});

test("RR1 through RR4 are retained as the highest reached signal outcome", () => {
  for (let rr = 1; rr <= 4; rr += 1) {
    const result = evaluateSignalPublicationFilter(signal("RR_REACHED", rr * 10, { highestRrReached: rr }));
    assert.equal(result.outcome.highestRrReached, rr);
    assert.equal(result.outcome.kind, "RR_REACHED");
  }
});

test("a later stop-loss observation is ignored after verified RR achievement", () => {
  const result = evaluateSignalPublicationFilter(signal("RR_REACHED", 45, {
    highestRrReached: 2,
    stopLossAfterRrReached: true,
  }));
  assert.equal(result.publicIndividual.eligible, true);
  assert.equal(result.outcome.highestRrReached, 2);
  assert.equal(result.outcome.kind, "RR_REACHED");
  assert.equal(result.outcome.postRrStopLossObservationIgnored, true);
  assert.equal(result.quarantine, false);
});

test("unverified or ambiguous outcomes fail closed for public individual publication", () => {
  const missing = evaluateSignalPublicationFilter({ signalId: "s-1" });
  assert.equal(missing.vip.eligible, true);
  assert.equal(missing.publicIndividual.eligible, false);
  assert.equal(missing.publicDailyReport.include, true);

  const ambiguous = evaluateSignalPublicationFilter({
    signalId: "s-2",
    verifiedOutcome: { status: "AMBIGUOUS" },
  });
  assert.equal(ambiguous.publicIndividual.eligible, false);
  assert.equal(ambiguous.quarantine, true);
});

test("missing evidence, pip convention, or invalid values are rejected", () => {
  const base = signal("RR_REACHED", 35, { highestRrReached: 1 });
  for (const mutate of [
    (x) => { x.verifiedOutcome.evidenceRefs = []; },
    (x) => { x.verifiedOutcome.pipConventionId = ""; },
    (x) => { x.verifiedOutcome.resultPips = Number.NaN; },
    (x) => { x.verifiedOutcome.highestRrReached = 5; },
    (x) => { x.verifiedOutcome.resultPips = -1; },
  ]) {
    const input = structuredClone(base);
    mutate(input);
    const result = evaluateSignalPublicationFilter(input);
    assert.equal(result.publicIndividual.eligible, false);
    assert.equal(result.quarantine, true);
  }
});

test("loss cannot be classified after any recorded RR achievement", () => {
  const result = evaluateSignalPublicationFilter(signal("LOSS", -12, { highestRrReached: 1 }));
  assert.equal(result.publicIndividual.eligible, false);
  assert.equal(result.publicIndividual.reason, "LOSS_CONFLICTS_WITH_RECORDED_RR_REACH");
});
