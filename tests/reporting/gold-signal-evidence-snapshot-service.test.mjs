import test from "node:test";
import assert from "node:assert/strict";
import { loadGoldSignalEvidenceSnapshot } from "../../src/reporting/gold-signal-evidence-snapshot-service.mjs";

const lookup = {
  serverNamespace: "OtetGroup-MT5",
  accountFingerprint: "sha256:" + "a".repeat(64),
  signalId: "XAUUSD.ecn:1796649540:BUY",
};
const event = {
  id: 21,
  event_type: "PENDING_ORDER_LIFECYCLE",
  source_ts_utc: "2026-12-07T10:00:00Z",
  rawEvent: {
    event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn",
    signal_id: lookup.signalId, order: 67511907,
    price_open: 3770.97, sl: 3767.55, tp: 3784.65, canonical: false,
  },
};

test("snapshot service delegates exact scoped lookup and returns immutable evidence", async () => {
  const calls = [];
  const snapshot = await loadGoldSignalEvidenceSnapshot({
    async listBySignal(input) {
      calls.push(input);
      return { status: "LINKED", events: [event] };
    },
  }, lookup);
  assert.deepEqual(calls, [lookup]);
  assert.equal(snapshot.signalId, lookup.signalId);
  assert.equal(snapshot.prices.entry[0].value, 3770.97);
  assert.equal(snapshot.prices.stopLoss[0].value, 3767.55);
  assert.equal(snapshot.prices.takeProfit[0].value, 3784.65);
  assert.equal(snapshot.outcomeClassification, "UNCLASSIFIED");
});

test("snapshot service rejects invalid repositories and lookup scope before querying", async () => {
  await assert.rejects(() => loadGoldSignalEvidenceSnapshot({}, lookup),
    /runner_event_evidence_repository_required/);
  let queried = false;
  const repository = { async listBySignal() { queried = true; return { status: "NO_LINK", events: [] }; } };
  await assert.rejects(() => loadGoldSignalEvidenceSnapshot(repository, {
    ...lookup, accountFingerprint: "not-a-fingerprint",
  }), /invalid_gold_signal_evidence_lookup/);
  assert.equal(queried, false);
});

test("snapshot service preserves ambiguous linkage without event attribution", async () => {
  const snapshot = await loadGoldSignalEvidenceSnapshot({
    async listBySignal() { return { status: "AMBIGUOUS", events: [] }; },
  }, lookup);
  assert.equal(snapshot.linkStatus, "AMBIGUOUS");
  assert.deepEqual(snapshot.sourceEvents, []);
});
