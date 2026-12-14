import test from "node:test";
import assert from "node:assert/strict";
import { buildGoldSignalEvidenceSnapshot } from "../../src/reporting/gold-signal-evidence-snapshot.mjs";

const signalId = "XAUUSD.ecn:1796649540:BUY";
const pending = {
  id: 11,
  event_type: "PENDING_ORDER_LIFECYCLE",
  source_ts_utc: "2026-12-07T10:00:00Z",
  rawEvent: {
    event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn", signal_id: signalId,
    order: 67511907, state: "PLACED", price_open: 3770.97, sl: 3767.55,
    tp: 3784.65, canonical: false,
  },
};
const deal = {
  id: 12,
  event_type: "TELEGRAM_DEAL_LIFECYCLE",
  source_ts_utc: "2026-12-07T10:01:00Z",
  rawEvent: {
    event: "TELEGRAM_DEAL_LIFECYCLE", symbol: "XAUUSD.ecn", signal_id: signalId,
    deal: 66415507, order: 67511907, position: 67511907,
    entry_price: 3770.96, theoretical_entry: 3770.97,
    theoretical_sl: 3767.55, theoretical_tp: 3784.6499999999983,
    exit_price: 3770.96, profit: 0, commission: 0, net: 0, canonical: false,
  },
};
const trail = {
  id: 13,
  event_type: "TRAIL_UPDATE",
  source_ts_utc: "2026-12-07T10:02:00Z",
  rawEvent: {
    event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 67511907,
    old_sl: 3767.55, new_sl: 3772.16, success: true, retcode: 10009, canonical: false,
  },
};

test("snapshot preserves theoretical and broker price evidence without merging meanings", () => {
  const snapshot = buildGoldSignalEvidenceSnapshot({
    status: "LINKED", events: [pending, deal, trail],
  }, signalId);
  assert.equal(snapshot.linkStatus, "LINKED");
  assert.equal(snapshot.evidenceCount, 3);
  assert.deepEqual(snapshot.prices.entry.map((item) => [item.sourceField, item.value]), [
    ["price_open", 3770.97],
    ["entry_price", 3770.96],
    ["theoretical_entry", 3770.97],
  ]);
  assert.deepEqual(snapshot.prices.stopLoss.map((item) => [item.sourceField, item.value]), [
    ["sl", 3767.55],
    ["theoretical_sl", 3767.55],
  ]);
  assert.deepEqual(snapshot.prices.takeProfit.map((item) => [item.sourceField, item.value]), [
    ["tp", 3784.65],
    ["theoretical_tp", 3784.6499999999983],
  ]);
  assert.deepEqual(snapshot.prices.trailingStopLoss.map((item) => [item.sourceField, item.value]), [
    ["old_sl", 3767.55],
    ["new_sl", 3772.16],
  ]);
  assert.equal(snapshot.identities[1].dealId, 66415507);
  assert.equal(snapshot.identities[1].positionId, 67511907);
  assert.equal(snapshot.sourceEvents[1].rawEvent.theoretical_tp, 3784.6499999999983);
  assert.equal(snapshot.lifecycleClassification, "UNCLASSIFIED");
  assert.equal(snapshot.outcomeClassification, "UNCLASSIFIED");
  assert.equal(snapshot.reportingEligibility, "NOT_ESTABLISHED");
  assert.equal(Object.isFrozen(snapshot.prices.takeProfit[0]), true);
  assert.equal(Object.isFrozen(deal.rawEvent), false);
  assert.equal(Object.isFrozen(pending.rawEvent), false);
  assert.equal(Object.isFrozen(trail.rawEvent), false);
});

test("ambiguous and unlinked query results never expose events", () => {
  for (const status of ["AMBIGUOUS", "NO_LINK", "QUERY_LIMIT_EXCEEDED"]) {
    const snapshot = buildGoldSignalEvidenceSnapshot({ status, events: [] }, signalId);
    assert.equal(snapshot.linkStatus, status);
    assert.equal(snapshot.evidenceCount, 0);
    assert.deepEqual(snapshot.sourceEvents, []);
    assert.equal(snapshot.outcomeClassification, "UNCLASSIFIED");
  }
});

test("linked result rejects missing evidence and cross-signal event contamination", () => {
  assert.throws(() => buildGoldSignalEvidenceSnapshot({ status: "LINKED", events: [] }, signalId),
    /linked_signal_requires_evidence/);
  assert.throws(() => buildGoldSignalEvidenceSnapshot({
    status: "LINKED", events: [{ ...deal, rawEvent: { ...deal.rawEvent, signal_id: "other" } }],
  }, signalId), /signal_event_identity_mismatch/);
});

test("invalid query result and signal identity are rejected", () => {
  assert.throws(() => buildGoldSignalEvidenceSnapshot({ status: "UNKNOWN", events: [] }, signalId),
    /invalid_signal_event_query_result/);
  assert.throws(() => buildGoldSignalEvidenceSnapshot({ status: "NO_LINK", events: [] }, " "),
    /invalid_signal_id/);
  assert.throws(() => buildGoldSignalEvidenceSnapshot({
    status: "NO_LINK", events: [deal],
  }, signalId), /unlinked_signal_must_not_expose_events/);
});
