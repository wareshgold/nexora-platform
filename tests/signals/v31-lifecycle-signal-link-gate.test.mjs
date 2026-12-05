import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { evaluateV31LifecycleSignalLink } from "../../src/signals/v31-lifecycle-signal-link-gate.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/signals/v31-lifecycle-signal-link-fixtures.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

function buildObservation(item) {
  return {
    source_observation_id: item.observation_id,
    source_event: item.source_event,
    source_version: "SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101",
    canonical: item.canonical ?? false,
    raw_payload: { broker_observation: item.id, preserved: true },
  };
}

test("link fixture set is synthetic, non-canonical, and uniquely identified", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.canonical, false);
  assert.equal(new Set(fixture.cases.map((item) => item.id)).size, fixture.cases.length);
  assert.equal(fixture.cases.length, 8);
});

test("only one exact existing signal link is accepted, with raw payload preserved", () => {
  const item = fixture.cases[0];
  const observation = buildObservation(item);
  const result = evaluateV31LifecycleSignalLink(
    observation,
    item.existing_signal_ids.map((source_signal_id) => ({ source_signal_id })),
    { linked_signal_ids: item.linked_signal_ids },
  );

  assert.equal(result.accepted, true);
  assert.equal(result.disposition, "LINKED_RAW_OBSERVATION");
  assert.equal(result.sourceSignalId, "signal-001");
  assert.equal(result.rawPayload, observation.raw_payload);
  assert.equal(result.canonical, false);
  assert.equal(result.lifecycleStatus, null);
  assert.equal(result.publishNotification, false);
});

test("unlinked, ambiguous, missing, and untrusted cases fail closed", () => {
  for (const item of fixture.cases.slice(1)) {
    const result = evaluateV31LifecycleSignalLink(
      buildObservation(item),
      item.existing_signal_ids.map((source_signal_id) => ({ source_signal_id })),
      { linked_signal_ids: item.linked_signal_ids },
    );
    assert.equal(result.accepted, false, item.id);
    assert.equal(result.disposition, item.expected_disposition, item.id);
    assert.equal(result.lifecycleStatus, null, item.id);
    assert.equal(result.publishNotification, false, item.id);
  }
});

test("link gate never invents source identity or lifecycle semantics", () => {
  const observation = buildObservation(fixture.cases[0]);
  const result = evaluateV31LifecycleSignalLink(
    observation,
    [{ source_signal_id: "signal-001" }],
    { linked_signal_ids: ["signal-001"] },
  );
  assert.equal(result.sourceObservationId, observation.source_observation_id);
  assert.equal(result.sourceEvent, observation.source_event);
  assert.equal(result.sourceVersion, observation.source_version);
  assert.equal("filledQuantity" in result, false);
  assert.equal("remainingQuantity" in result, false);
  assert.equal("realizedResult" in result, false);
  assert.equal("customerStatus" in result, false);
});
