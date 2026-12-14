import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/signals/v31-lifecycle-source-observations.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

test("lifecycle fixture set is synthetic and explicitly non-canonical", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.canonical, false);
  assert.equal(fixture.source_version, "SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101");
  assert.ok(Array.isArray(fixture.cases));
  assert.equal(fixture.cases.length, 11);
});

test("lifecycle fixture IDs are unique and event types are source-observed", () => {
  const ids = fixture.cases.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  const allowed = new Set([
    "PENDING_ORDER_LIFECYCLE",
    "PENDING_ORDER_EXPIRED",
    "TELEGRAM_DEAL_LIFECYCLE",
    "POSITION_LIFECYCLE",
    "TRAIL_UPDATE",
  ]);
  assert.ok(fixture.cases.every((item) => allowed.has(item.source_event)));
  assert.ok(fixture.cases.every((item) =>
    typeof item.expected_handling === "string" && item.expected_handling.length > 0
  ));
});

test("fixtures fail closed for ambiguous or unconfirmed lifecycle states", () => {
  const byId = Object.fromEntries(fixture.cases.map((item) => [item.id, item]));
  assert.match(byId.ttl_elapsed_but_cancel_failed.expected_handling, /DO_NOT_MARK_CANCELLED/);
  assert.match(byId.ttl_dry_run.expected_handling, /DO_NOT_MARK_CANCELLED/);
  assert.match(byId.pending_order_partial.expected_handling, /DO_NOT_INFER_FULL_FILL/);
  assert.match(byId.multiple_linked_orders_with_signal_metadata.expected_handling, /QUARANTINE/);
  assert.match(byId.position_snapshot_profit.expected_handling, /DO_NOT_REPORT_AS_REALIZED/);
});
