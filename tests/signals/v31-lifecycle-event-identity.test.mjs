import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  here,
  "../fixtures/signals/v31-lifecycle-event-identity-fixtures.json",
);
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

test("identity audit fixtures are synthetic and non-canonical", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.canonical, false);
  assert.equal(
    fixture.source_version,
    "SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101",
  );
  assert.equal(fixture.cases.length, 15);
  assert.equal(
    new Set(fixture.cases.map((item) => item.id)).size,
    fixture.cases.length,
  );
});

test("deal ticket is scoped and not silently declared globally unique", () => {
  const cases = Object.fromEntries(fixture.cases.map((item) => [item.id, item]));
  assert.equal(cases.deal_ticket_replay_same_namespace.expected,
    "DEDUPLICATE_WITHIN_APPROVED_NAMESPACE");
  assert.match(cases.deal_ticket_same_number_other_account.unresolved, /namespace/);
  assert.match(cases.deal_ticket_same_number_other_account.expected, /DO_NOT_COLLIDE/);
});

test("order and position state markers are not promoted to immutable event IDs", () => {
  const cases = Object.fromEntries(fixture.cases.map((item) => [item.id, item]));
  assert.match(cases.order_state_recurrence.expected, /DO_NOT_TREAT_STATE_MARKER_AS_EVENT_ID/);
  assert.match(cases.order_same_state_payload_changed.expected, /SUPPRESSES_CHANGED_PAYLOAD/);
  assert.match(cases.position_non_marker_fields_changed.expected, /SUPPRESSES_CHANGED_PAYLOAD/);
  assert.match(cases.position_marker_recurrence.expected, /DO_NOT_TREAT_MARKER_AS_EVENT_ID/);
});

test("ambiguous broker linkage fails closed and history failure is not empty history", () => {
  const cases = Object.fromEntries(fixture.cases.map((item) => [item.id, item]));
  assert.match(cases.multiple_signal_metadata_same_position.expected, /QUARANTINE/);
  assert.match(cases.one_signal_metadata_same_position.expected, /EXACT_SINGLE_LINK/);
  assert.match(cases.no_signal_metadata.expected, /DEFER/);
  assert.match(cases.history_empty_vs_failure.expected, /NONE_OR_EXCEPTION_DEFER/);
});

test("restart and timestamp fixtures preserve source limits", () => {
  const cases = Object.fromEntries(fixture.cases.map((item) => [item.id, item]));
  assert.match(cases.restart_pending_outbox.expected, /ORIGINAL_DURABLE_PAYLOAD/);
  assert.match(cases.deal_second_resolution_timestamp.expected, /PRESERVE_RAW_TIME/);
  assert.match(cases.position_timestamp_absent.expected, /DO_NOT_INVENT_CHRONOLOGY/);
});
