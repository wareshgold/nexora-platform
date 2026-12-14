import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { adaptV31RunnerSignalCandidates } from "../../src/signals/v31-runner-signal-adapter.mjs";

const here = dirname(fileURLToPath(import.meta.url));
function fx(name) {
  return readFileSync(join(here, "..", "fixtures", "signals", "multi-order-cases", name), "utf8");
}

test("BASELINE: one candidate + one accepted order produces ORDER_ACCEPTED_SIGNAL_CANDIDATE", () => {
  const r = adaptV31RunnerSignalCandidates(fx("baseline-single-order.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(r.signals[0].publicationAuthorized, false);
  assert.equal(r.signals[0].publishNotification, false);
  assert.equal(r.summary.orderAcceptedCandidates, 1);
});

test("M1 (first wins): Case A two candidates -> first accepted pair wins (candidate 1 + order 1)", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-a-two-candidates-buy-deeper.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(r.signals[0].signal.entry, 3000.40);
  assert.equal(r.signals[0].source.brokerOrderTicket, 10000002);
  assert.equal(r.summary.orderAcceptedCandidates, 1);
});

test("M1 (first wins): Case B first accepted, second rejected -> first pair wins", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-b-accepted-then-rejected.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(r.signals[0].signal.entry, 3000.40);
  assert.equal(r.signals[0].source.brokerOrderTicket, 10000004);
});

test("M1 (first wins): Case C two accepted orders -> first pair wins", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-c-two-accepted-lower.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(r.signals[0].signal.entry, 3570.97);
  assert.equal(r.signals[0].source.brokerOrderTicket, 10000005);
});

test("M1 (first wins): Case D two accepted SELL orders -> first pair wins", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-d-two-accepted-sell-higher.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "ORDER_ACCEPTED_SIGNAL_CANDIDATE");
  assert.equal(r.signals[0].signal.direction, "SELL");
  assert.equal(r.signals[0].signal.entry, 3665.22);
  assert.equal(r.signals[0].source.brokerOrderTicket, 10000007);
});

// Deferred models (M2/M3/M4) and open decisions
test.todo("M2 (per attempt): Case A publishes two publications, one per accepted ticket");
test.todo("M3 (attempt child list): Case A publishes one publication with both attempts as child list");
test.todo("M4 (settled geometry only): Case A publishes nothing until the bar closes");
test.todo("D5 rule: ORDER_RESULT projected order_ticket = tracked_order or documented null");
test.todo("D8 rule: replaying the 4 historical signals publishes N backfill messages or none");