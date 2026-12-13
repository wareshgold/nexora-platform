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

test("CURRENT BEHAVIOR (blocked by D1): Case A two candidates -> QUARANTINED DUPLICATE_CANDIDATE_EVENTS", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-a-two-candidates-buy-deeper.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "QUARANTINED");
  assert.equal(r.signals[0].reason, "DUPLICATE_CANDIDATE_EVENTS");
  assert.equal(r.summary.orderAcceptedCandidates, 0);
});

test("CURRENT BEHAVIOR (blocked by D1): Case B accepted then rejected -> QUARANTINED", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-b-accepted-then-rejected.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "QUARANTINED");
  assert.equal(r.signals[0].reason, "DUPLICATE_CANDIDATE_EVENTS");
});

test("CURRENT BEHAVIOR (blocked by D1): Case C two accepted orders -> QUARANTINED", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-c-two-accepted-lower.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "QUARANTINED");
  assert.equal(r.signals[0].reason, "DUPLICATE_CANDIDATE_EVENTS");
});

test("CURRENT BEHAVIOR (blocked by D1): Case D two accepted SELL orders -> QUARANTINED", () => {
  const r = adaptV31RunnerSignalCandidates(fx("case-d-two-accepted-sell-higher.jsonl"));
  assert.equal(r.signals.length, 1);
  assert.equal(r.signals[0].status, "QUARANTINED");
  assert.equal(r.signals[0].reason, "DUPLICATE_CANDIDATE_EVENTS");
});

// ==== FUTURE: after D1 (model choice) is decided, replace each todo ====
test.todo("M1 (first wins): Case A publishes first candidate + first order, second stays in evidence only");
test.todo("M2 (per attempt): Case A publishes two publications, one per accepted ticket");
test.todo("M3 (attempt child list): Case A publishes one publication with both attempts as child list");
test.todo("M4 (settled geometry only): Case A publishes nothing until the bar closes");

test.todo("M1: Case B publishes first accepted order, rejected order recorded but not merged");
test.todo("M2: Case B publishes first accepted order only (second rejected)");
test.todo("M3: Case B publishes accepted attempt, rejected attempt as child entry");
test.todo("M4: Case B waits for bar close then publishes the accepted attempt");

test.todo("D4 rule: one accepted + one rejected under same signal_id produces deterministic status");
test.todo("D5 rule: ORDER_RESULT projected order_ticket = tracked_order or documented null");
test.todo("D9 rule: geometry change for same signal_id does/does not require second identity");
test.todo("D8 rule: replaying the 4 historical signals publishes N backfill messages or none");