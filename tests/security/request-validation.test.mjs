import test from "node:test";
import assert from "node:assert/strict";
import {
  isPositiveSafeInteger, parseUniquePositiveIds, parseIsoTimestamp,
  isBoundedString, hasAllowedOrigin,
} from "../../src/security/request-validation.mjs";

test("positive safe integer validation rejects zero, negatives and unsafe values", () => {
  assert.equal(isPositiveSafeInteger(1), true);
  assert.equal(isPositiveSafeInteger(0), false);
  assert.equal(isPositiveSafeInteger(-1), false);
  assert.equal(isPositiveSafeInteger(Number.MAX_SAFE_INTEGER + 1), false);
});

test("ID list validation requires bounded, unique, positive IDs", () => {
  assert.deepEqual(parseUniquePositiveIds([1, "2"], 3), [1, 2]);
  assert.equal(parseUniquePositiveIds([], 3), null);
  assert.equal(parseUniquePositiveIds([1, 1], 3), null);
  assert.equal(parseUniquePositiveIds([0], 3), null);
  assert.equal(parseUniquePositiveIds([1, 2, 3], 2), null);
});

test("timestamp parser requires ISO date-time with explicit timezone", () => {
  assert.equal(parseIsoTimestamp("2026-12-03T08:30:00Z"), "2026-12-03T08:30:00.000Z");
  assert.equal(parseIsoTimestamp("2026-12-03 08:30:00"), null);
  assert.equal(parseIsoTimestamp("2026-12-03T08:30:00"), null);
  assert.equal(parseIsoTimestamp("not-a-date"), null);
  assert.equal(parseIsoTimestamp("2026-02-31T08:30:00Z"), null);
});

test("bounded string validation does not silently truncate", () => {
  assert.equal(isBoundedString("NEXORA", 10), true);
  assert.equal(isBoundedString("", 10), false);
  assert.equal(isBoundedString("", 10, { allowEmpty: true }), true);
  assert.equal(isBoundedString("too long", 3), false);
});

test("Origin must be present and same-origin or explicitly allowlisted", () => {
  const same = new Request("https://admin.example/api/action", { headers: { Origin: "https://admin.example" } });
  const allowed = new Request("https://worker.example/api/action", { headers: { Origin: "https://admin.example" } });
  const absent = new Request("https://admin.example/api/action");
  assert.equal(hasAllowedOrigin(same), true);
  assert.equal(hasAllowedOrigin(allowed, ["https://admin.example"]), true);
  assert.equal(hasAllowedOrigin(allowed), false);
  assert.equal(hasAllowedOrigin(absent), false);
});
