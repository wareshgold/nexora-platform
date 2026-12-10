import test from "node:test";
import assert from "node:assert/strict";
import { adaptRunnerLifecycleEvents, correlateRunnerLifecycleEvents } from "../../src/reporting/runner-lifecycle-event-adapter.mjs";

const signalEntry = {
  ts_utc: "2026-12-07T11:19:32.938193+00:00",
  event: "TELEGRAM_DEAL_LIFECYCLE",
  symbol: "XAUUSD.ecn",
  deal: 66415507,
  order: 67511907,
  position: 67511907,
  signal_id: "XAUUSD.ecn:1796649540:BUY",
  entry: 0,
  reason: 3,
  entry_price: 3770.96,
  theoretical_entry: 3770.97,
  theoretical_sl: 3767.55,
  theoretical_tp: 3784.6499999999983,
  exit_price: 3770.96,
  profit: 0,
  commission: 0,
  swap: 0,
  net: 0,
  telegram: { success: true, detail: "HTTP_200" },
  canonical: false,
};

test("Runner event adapter accepts JSONL and preserves exact source evidence", () => {
  const pending = { event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn", order: 67511907,
    state: "PLACED", price_open: 3770.97, sl: 3767.55, tp: 3784.65, canonical: false };
  const result = adaptRunnerLifecycleEvents([pending, signalEntry]);
  assert.equal(result.status, "OK");
  assert.equal(result.accepted, 2);
  assert.equal(result.events[0].orderId, 67511907);
  assert.equal(result.events[0].rawEvent.price_open, 3770.97);
  assert.equal(result.events[1].signalId, "XAUUSD.ecn:1796649540:BUY");
  assert.equal(result.events[1].dealId, 66415507);
  assert.equal(result.events[1].positionId, 67511907);
  assert.equal(result.events[1].rawEvent.canonical, false);
});

test("explicit theoretical prices project RR1-RR4 for display without asserting target events", () => {
  const result = adaptRunnerLifecycleEvents([signalEntry]);
  assert.deepEqual(result.events[0].targetProjection, {
    status: "AVAILABLE_DISPLAY_ONLY",
    direction: "BUY",
    entry: 3770.97,
    stopLoss: 3767.55,
    takeProfit: 3784.6499999999983,
    levels: { rr1: "3774.39", rr2: "3777.81", rr3: "3781.23", rr4: "3784.65" },
  });
  for (const key of ["rr1Reached", "filledTarget", "lifecycleStatus", "finalOutcome"]) {
    assert.equal(key in result.events[0], false);
  }
});

test("SELL projection uses the signal direction and source theoretical TP", () => {
  const sell = { ...signalEntry, signal_id: "XAUUSD.ecn:1796649540:SELL",
    theoretical_entry: 3788.58, theoretical_sl: 3793.14, theoretical_tp: 3770.34 };
  const result = adaptRunnerLifecycleEvents([sell]);
  assert.deepEqual(result.events[0].targetProjection.levels,
    { rr1: "3784.02", rr2: "3779.46", rr3: "3774.90", rr4: "3770.34" });
});

test("exit deal with same signal identity remains a raw lifecycle event, not an assumed final close", () => {
  const exit = { ...signalEntry, deal: 66415891, order: 67512349, entry: 1, reason: 4,
    exit_price: 3772.14, profit: 1.18, commission: -0.05, net: 1.13 };
  const result = adaptRunnerLifecycleEvents([signalEntry, exit]);
  assert.equal(result.events[1].signalId, result.events[0].signalId);
  assert.equal(result.events[1].positionId, result.events[0].positionId);
  assert.equal(result.events[1].rawEvent.entry, 1);
  assert.equal("finalOutcome" in result.events[1], false);
});

test("TRAIL_UPDATE preserves broker response evidence without asserting risk-free activation", () => {
  const trail = { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 67511907,
    old_sl: 3767.55, new_sl: 3772.16, success: true, retcode: 10009,
    comment: "Request executed", canonical: false };
  const result = adaptRunnerLifecycleEvents([trail]);
  assert.equal(result.events[0].positionId, 67511907);
  assert.equal(result.events[0].rawEvent.success, true);
  assert.equal(result.events[0].rawEvent.new_sl, 3772.16);
  assert.equal("riskFreeActivated" in result.events[0], false);
});

test("inconsistent theoretical TP is retained but RR projection is withheld", () => {
  const inconsistent = { ...signalEntry, theoretical_tp: 3780 };
  const result = adaptRunnerLifecycleEvents([inconsistent]);
  assert.equal(result.events[0].targetProjection.status, "UNAVAILABLE");
  assert.equal(result.events[0].targetProjection.reason, "source_take_profit_does_not_match_rr4");
  assert.equal(result.events[0].rawEvent.theoretical_tp, 3780);
});

test("malformed JSONL and unsupported event types are quarantined", () => {
  const result = adaptRunnerLifecycleEvents([
    JSON.stringify(signalEntry),
    "{not-json",
    JSON.stringify({ event: "UNRECOGNIZED", symbol: "XAUUSD.ecn" }),
  ].join("\n"));
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.accepted, 1);
  assert.equal(result.quarantined.length, 2);
  assert.equal(result.complete, false);
});

test("valid JSONL empty input is distinct from malformed input", () => {
  assert.equal(adaptRunnerLifecycleEvents("\n  \n").status, "OK");
  assert.equal(adaptRunnerLifecycleEvents("{bad").status, "QUARANTINED");
});

test("non-gold events are preserved as quarantined evidence", () => {
  const result = adaptRunnerLifecycleEvents([{ ...signalEntry, symbol: "EURUSD" }]);
  assert.equal(result.status, "QUARANTINED");
  assert.equal(result.quarantined[0].reason, "EXACT_XAUUSD_SYMBOL_REQUIRED");
});


test("explicit order/position bridges link pending, entry, position, and trailing events", () => {
  const events = [
    { event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn", order: 67511907 },
    { ...signalEntry },
    { event: "POSITION_LIFECYCLE", symbol: "XAUUSD.ecn", position: 67511907 },
    { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn", position: 67511907 },
    { ...signalEntry, deal: 66415891, order: 67512349, entry: 1 },
  ];
  const adapted = adaptRunnerLifecycleEvents(events);
  const linked = correlateRunnerLifecycleEvents(adapted);
  assert.equal(linked.groups.length, 1);
  assert.equal(linked.groups[0].status, "LINKED");
  assert.equal(linked.groups[0].signalId, signalEntry.signal_id);
  assert.deepEqual(linked.groups[0].orderIds, [67511907, 67512349]);
  assert.deepEqual(linked.groups[0].positionIds, [67511907]);
  assert.deepEqual(linked.groups[0].dealIds, [66415507, 66415891]);
});

test("two signal IDs connected through one broker order are quarantined as ambiguous", () => {
  const first = { ...signalEntry };
  const second = { ...signalEntry, signal_id: "XAUUSD.ecn:1796649600:SELL", theoretical_entry: 3788.58,
    theoretical_sl: 3793.14, theoretical_tp: 3770.34 };
  const bridge = { event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn", order: 67511907 };
  const linked = correlateRunnerLifecycleEvents(adaptRunnerLifecycleEvents([first, bridge, second]));
  assert.equal(linked.groups.length, 1);
  assert.equal(linked.groups[0].status, "AMBIGUOUS_SIGNAL_LINK");
  assert.equal(linked.groups[0].signalId, null);
  assert.equal(linked.ambiguous, 1);
});

test("matching numeric order and position IDs do not link without an explicit bridge event", () => {
  const order = { event: "PENDING_ORDER_LIFECYCLE", symbol: "XAUUSD.ecn", order: 12345 };
  const position = { event: "POSITION_LIFECYCLE", symbol: "XAUUSD.ecn", position: 12345 };
  const linked = correlateRunnerLifecycleEvents(adaptRunnerLifecycleEvents([order, position]));
  assert.equal(linked.groups.length, 2);
  assert.equal(linked.unlinked, 2);
});


test("operator-supplied aligned-tail event-type distribution remains explicitly quarantined where unsupported", () => {
  const counts = {
    CANDIDATE: 7,
    EXECUTION_BLOCKED: 2,
    MT5_DEAL_HISTORY_QUERY_FAILED: 3,
    ORDER_ATTEMPT: 7,
    ORDER_RESULT: 7,
    PENDING_ORDER_LIFECYCLE: 11,
    PENDING_ORDER_TTL_SKIPPED: 2,
    POSITION_LIFECYCLE: 10,
    SESSION_GATE: 7,
    TELEGRAM_DEAL_LIFECYCLE: 11,
    TELEGRAM_DEAL_NOTIFICATION_DELIVERED: 1,
    TELEGRAM_SIGNAL: 6,
    TELEGRAM_SIGNAL_RETRY: 82,
    TRAIL_DEFERRED: 14,
    TRAIL_UPDATE: 6,
  };
  const synthetic = Object.entries(counts).flatMap(([event, count]) =>
    Array.from({ length: count }, (_, index) => ({
      event, symbol: "XAUUSD.ecn", synthetic_fixture: true, fixture_index: index,
    })));
  const result = adaptRunnerLifecycleEvents(synthetic);
  assert.equal(result.received, 176);
  assert.equal(result.accepted, 55);
  assert.equal(result.quarantined.length, 121);
  assert.equal(result.status, "PARTIAL");
  assert.equal(result.quarantined.filter((item) => item.reason === "UNSUPPORTED_EVENT_TYPE").length, 121);
  assert.equal(result.events.every((item) => item.rawEvent.synthetic_fixture === true), true);
  assert.equal(result.quarantined.every((item) => item.rawEvent.synthetic_fixture === true), true);
});
