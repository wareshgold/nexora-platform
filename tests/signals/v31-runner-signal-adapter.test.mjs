import test from "node:test";
import assert from "node:assert/strict";
import { adaptV31RunnerSignalCandidates } from "../../src/signals/v31-runner-signal-adapter.mjs";

const candidateEvent = (overrides = {}) => ({
  ts_utc: "2026-12-09T10:00:00.000Z",
  event: "CANDIDATE",
  symbol: "XAUUSD.ecn",
  signal_id: "XAUUSD.ecn:1796810400:BUY",
  execution_semantics: "PENDING_LIMIT_RESEARCH",
  candidate: {
    signal_id: "XAUUSD.ecn:1796810400:BUY",
    symbol: "XAUUSD.ecn",
    direction: "BUY",
    trigger_time: 1796810400,
    theoretical_entry: 4200.1,
    sl: 4195.1,
    tp: 4220.1,
    risk: 5,
    volume: 0.01,
  },
  ...overrides,
});

const acceptedOrderEvent = (overrides = {}) => ({
  ts_utc: "2026-12-09T10:00:01.000Z",
  event: "ORDER_RESULT",
  symbol: "XAUUSD.ecn",
  signal_id: "XAUUSD.ecn:1796810400:BUY",
  success: true,
  demo_only: true,
  tracked_order: 123456,
  result: { ok: true, order: 123456, deal: 0 },
  ...overrides,
});

test("projects only a source candidate with its successful Demo broker order result", () => {
  const result = adaptV31RunnerSignalCandidates([
    { event: "START", symbol: "XAUUSD.ecn" },
    acceptedOrderEvent(),
    candidateEvent(),
    { event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn" },
  ]);

  assert.equal(result.mode, "INGESTION_PROJECTION_ONLY_NO_DELIVERY");
  assert.equal(result.summary.orderAcceptedCandidates, 1);
  assert.equal(result.ignoredEventCount, 2);
  const signal = result.signals[0];
  assert.equal(signal.status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(signal.entryStatus, "ENTRY_PENDING");
  assert.equal(signal.signal.entry, 4200.1);
  assert.equal(signal.signal.sl, 4195.1);
  assert.equal(signal.signal.tp, 4220.1);
  assert.equal(signal.source.brokerOrderTicket, 123456);
  assert.equal(signal.publicationAuthorized, false);
  assert.equal(signal.publishNotification, false);
});

test("candidate without a broker result remains awaiting and cannot be published", () => {
  const result = adaptV31RunnerSignalCandidates([candidateEvent()]);
  assert.equal(result.signals[0].status, "AWAITING_ORDER_RESULT");
  assert.equal(result.signals[0].publicationAuthorized, false);
});

test("a rejected order is retained as not accepted, not converted into a signal", () => {
  const result = adaptV31RunnerSignalCandidates([
    candidateEvent(),
    acceptedOrderEvent({ success: false, result: { ok: false, reason: "BROKER_REJECTED" } }),
  ]);
  assert.equal(result.signals[0].status, "ORDER_NOT_ACCEPTED");
  assert.equal(result.summary.orderAcceptedCandidates, 0);
});

test("mismatched broker order ticket is quarantined", () => {
  const result = adaptV31RunnerSignalCandidates([
    candidateEvent(),
    acceptedOrderEvent({ tracked_order: 123456, result: { ok: true, order: 123457 } }),
  ]);
  assert.equal(result.signals[0].status, "QUARANTINED");
  assert.equal(result.signals[0].reason, "BROKER_ORDER_TICKET_CONFLICT");
});

test("M1: duplicate candidate with single accepted order pairs first candidate with first order", () => {
  const result = adaptV31RunnerSignalCandidates([
    candidateEvent(),
    candidateEvent({ ts_utc: "2026-12-09T10:00:02.000Z" }),
    acceptedOrderEvent(),
  ]);
  assert.equal(result.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(result.signals[0].source.brokerOrderTicket, 123456);
});

test("foreign symbols and unsupported execution semantics are quarantined", () => {
  const foreign = adaptV31RunnerSignalCandidates([
    candidateEvent({ symbol: "EURUSD", candidate: { ...candidateEvent().candidate, symbol: "EURUSD" } }),
    acceptedOrderEvent({ symbol: "EURUSD" }),
  ]);
  assert.equal(foreign.signals[0].status, "QUARANTINED");
  assert.equal(foreign.signals[0].reason, "EXACT_XAUUSD_SYMBOL_REQUIRED");

  const mode = adaptV31RunnerSignalCandidates([
    candidateEvent({ execution_semantics: "MARKET" }),
    acceptedOrderEvent(),
  ]);
  assert.equal(mode.signals[0].reason, "UNSUPPORTED_EXECUTION_SEMANTICS");
});

test("malformed JSONL is quarantined while unrelated valid events are counted as ignored", () => {
  const input = [
    JSON.stringify(candidateEvent()),
    "{not-json",
    JSON.stringify({ event: "TRAIL_UPDATE", symbol: "XAUUSD.ecn" }),
    JSON.stringify(acceptedOrderEvent()),
  ].join("\n");
  const result = adaptV31RunnerSignalCandidates(input);
  assert.equal(result.quarantined.length, 1);
  assert.equal(result.quarantined[0].reason, "INVALID_JSON_LINE");
  assert.equal(result.ignoredEventCount, 1);
  assert.equal(result.summary.orderAcceptedCandidates, 1);
});

test("signals are deterministically ordered by exact source signal ID", () => {
  const first = candidateEvent({ signal_id: "signal-b", candidate: { ...candidateEvent().candidate, signal_id: "signal-b" } });
  const second = candidateEvent({ signal_id: "signal-a", candidate: { ...candidateEvent().candidate, signal_id: "signal-a" } });
  const result = adaptV31RunnerSignalCandidates([
    first, acceptedOrderEvent({ signal_id: "signal-b" }),
    second, acceptedOrderEvent({ signal_id: "signal-a" }),
  ]);
  assert.deepEqual(result.signals.map((item) => item.signalId), ["signal-a", "signal-b"]);
});