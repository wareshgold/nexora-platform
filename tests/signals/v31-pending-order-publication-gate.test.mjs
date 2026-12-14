import test from "node:test";
import assert from "node:assert/strict";
import { evaluateV31PendingOrderPublication } from "../../src/signals/v31-pending-order-publication-gate.mjs";

const candidate = Object.freeze({
  entry: 4324.5,
  sl: 4320.5,
  tp: 4340.5,
});

const validResult = () => ({
  ok: true,
  dry_run: false,
  retcode: 10008,
  order: 987654321,
  deal: 0,
  order_mode: "PENDING_LIMIT_RESEARCH",
  verification: {
    verified: true,
    tolerance: 0.02,
    checks: { price: true, sl: true, tp: true },
    expected: { price: 4324.5, sl: 4320.5, tp: 4340.5 },
    observed: {
      price: 4324.51,
      sl: 4320.5,
      tp: 4340.5,
      source: "ACTIVE_ORDER",
    },
  },
});

const approvedPolicy = { sourcePolicyApproved: true };
const evaluate = (result, overrides = {}, policy = approvedPolicy) =>
  evaluateV31PendingOrderPublication(candidate, { ...result, ...overrides }, policy);

test("allows only a verified broker pending order and returns ENTRY_PENDING", () => {
  const result = evaluateV31PendingOrderPublication(candidate, validResult(), approvedPolicy);
  assert.deepEqual(result, {
    eligible: true,
    initialStatus: "ENTRY_PENDING",
    orderTicket: 987654321,
  });
});

test("rejects source events until the source policy is explicitly approved", () => {
  assert.equal(
    evaluateV31PendingOrderPublication(candidate, validResult()).reason,
    "SOURCE_POLICY_NOT_APPROVED",
  );
});

test("rejects gateway failure and ambiguous order-send result", () => {
  assert.equal(evaluate(validResult(), { ok: false, reason: "ORDER_SEND_NONE" }).eligible, false);
  assert.equal(evaluate(validResult(), { ok: false }).reason, "GATEWAY_RESULT_NOT_SUCCESSFUL");
});

test("rejects dry-run success even when ok is true", () => {
  assert.equal(evaluate(validResult(), { dry_run: true }).reason, "NOT_A_CONFIRMED_NON_DRY_RUN_RESULT");
});

test("rejects missing, zero, malformed, or unsafe numeric order tickets", () => {
  for (const order of [undefined, null, 0, -1, "0", "not-a-ticket", Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(evaluate(validResult(), { order }).eligible, false, String(order));
  }
  assert.equal(evaluate(validResult(), { order: "9876543210123456789" }).eligible, true);
});

test("rejects unsupported order modes", () => {
  assert.equal(evaluate(validResult(), { order_mode: "MARKET" }).reason, "UNSUPPORTED_ORDER_MODE");
});

test("rejects failed or incomplete broker verification", () => {
  assert.equal(
    evaluate(validResult(), { verification: { ...validResult().verification, verified: false } }).reason,
    "BROKER_LEVEL_VERIFICATION_FAILED",
  );
  assert.equal(
    evaluate(validResult(), {
      verification: {
        ...validResult().verification,
        checks: { price: true, sl: true, tp: false },
      },
    }).reason,
    "BROKER_LEVEL_CHECKS_INCOMPLETE",
  );
});

test("rejects a verification payload whose expected levels differ from source candidate", () => {
  const verification = validResult().verification;
  assert.equal(
    evaluate(validResult(), {
      verification: {
        ...verification,
        expected: { ...verification.expected, tp: 4341 },
      },
    }).reason,
    "VERIFIED_LEVELS_DO_NOT_MATCH_SOURCE_CANDIDATE",
  );
});

test("rejects broker-observed levels outside the gateway tolerance", () => {
  const verification = validResult().verification;
  assert.equal(
    evaluate(validResult(), {
      verification: {
        ...verification,
        observed: { ...verification.observed, price: 4324.6 },
      },
    }).reason,
    "BROKER_OBSERVED_LEVEL_OUTSIDE_VERIFICATION_TOLERANCE",
  );
});

test("rejects malformed candidate levels and malformed verification tolerance", () => {
  assert.equal(
    evaluateV31PendingOrderPublication({ ...candidate, sl: 0 }, validResult(), approvedPolicy).reason,
    "CANDIDATE_LEVELS_INVALID",
  );
  const verification = validResult().verification;
  assert.equal(
    evaluate(validResult(), {
      verification: { ...verification, tolerance: -1 },
    }).reason,
    "BROKER_VERIFICATION_PAYLOAD_INVALID",
  );
});

test("does not mutate source candidate or gateway result", () => {
  const input = validResult();
  const before = structuredClone(input);
  evaluateV31PendingOrderPublication(candidate, input, approvedPolicy);
  assert.deepEqual(input, before);
});
