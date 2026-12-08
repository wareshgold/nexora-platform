import test from "node:test";
import assert from "node:assert/strict";
import {
  getLastClosedTehranDailyWindow,
  getLastClosedTehranWeeklyWindow,
} from "../../src/reporting/tehran-gold-reporting-windows.mjs";

test("daily window closes at exactly 00:00 Tehran and returns the previous local day", () => {
  const before = getLastClosedTehranDailyWindow("2026-12-07T20:29:59.000Z");
  const boundary = getLastClosedTehranDailyWindow("2026-12-07T20:30:00.000Z");
  assert.equal(before.startLocalDate, "2026-12-06");
  assert.equal(before.endLocalDateExclusive, "2026-12-07");
  assert.equal(boundary.startLocalDate, "2026-12-07");
  assert.equal(boundary.endLocalDateExclusive, "2026-12-08");
  assert.equal(boundary.startUtc, "2026-12-06T20:30:00.000Z");
  assert.equal(boundary.endUtcExclusive, "2026-12-07T20:30:00.000Z");
});

test("weekly window is Monday 00:00 through Friday 24:00 Tehran", () => {
  const afterClose = getLastClosedTehranWeeklyWindow("2026-12-12T00:00:00+03:30");
  assert.equal(afterClose.startLocalDate, "2026-12-07");
  assert.equal(afterClose.endLocalDateExclusive, "2026-12-13");
  assert.equal(afterClose.startUtc, "2026-12-06T20:30:00.000Z");
  assert.equal(afterClose.endUtcExclusive, "2026-12-12T20:30:00.000Z");
  assert.equal(afterClose.durationMilliseconds, 5 * 24 * 60 * 60 * 1000);
});

test("before the current Friday close, the last completed week remains the prior week", () => {
  const result = getLastClosedTehranWeeklyWindow("2026-12-11T19:00:00Z");
  assert.equal(result.startLocalDate, "2026-11-30");
  assert.equal(result.endLocalDateExclusive, "2026-12-05");
});

test("Saturday and Sunday do not extend the Monday-Friday report interval", () => {
  const saturday = getLastClosedTehranWeeklyWindow("2026-12-12T08:00:00+03:30");
  const sunday = getLastClosedTehranWeeklyWindow("2026-12-13T08:00:00+03:30");
  assert.equal(saturday.startLocalDate, "2026-12-07");
  assert.equal(saturday.endLocalDateExclusive, "2026-12-12");
  assert.deepEqual(sunday, saturday);
});

test("invalid instants fail closed", () => {
  assert.throws(() => getLastClosedTehranDailyWindow("not-a-date"), /invalid_as_of_instant/);
  assert.throws(() => getLastClosedTehranWeeklyWindow(null), /invalid_as_of_instant/);
});
