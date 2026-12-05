import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { classifyV31DealDeliveryEvidence } from "../../src/signals/v31-deal-delivery-boundary-classifier.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/signals/v31-deal-delivery-crash-matrix-fixtures.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

test("crash matrix is synthetic, research-only, and based on restart-visible evidence", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.research_only, true);
  assert.match(fixture.evidence_basis, /Persisted evidence visible after restart/);
});

test("crash matrix covers every declared durable/external boundary exactly once", () => {
  const stages = fixture.cases.map((item) => item.stage);
  assert.deepEqual([...stages].sort(), [...fixture.required_stages].sort());
  assert.equal(new Set(stages).size, stages.length);
  assert.equal(new Set(fixture.cases.map((item) => item.id)).size, fixture.cases.length);
});

for (const item of fixture.cases) {
  test(`restart after ${item.stage} fails closed: ${item.id}`, () => {
    assert.equal(
      classifyV31DealDeliveryEvidence(item.evidence),
      item.expected,
      item.why,
    );
    assert.notEqual(
      item.expected,
      "SAFE_TO_SEND",
      "the current source does not persist evidence proving a send call never began",
    );
    assert.notEqual(
      item.expected,
      "SAFE_TO_RETRY",
      "the current source does not persist evidence proving definite non-acceptance",
    );
  });
}

test("a successful journal record blocks resend even when an outbox row remains", () => {
  const item = fixture.cases.find((entry) => entry.stage === "AFTER_JOURNAL_BEFORE_OUTBOX_DELETE");
  assert.ok(item);
  assert.equal(classifyV31DealDeliveryEvidence(item.evidence), "DO_NOT_RESEND_RECONCILE_LOCAL_STATE");
});
