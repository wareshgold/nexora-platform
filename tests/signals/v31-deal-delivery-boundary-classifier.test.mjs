import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { classifyV31DealDeliveryEvidence } from "../../src/signals/v31-deal-delivery-boundary-classifier.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/signals/v31-deal-delivery-boundary-fixtures.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

test("fixture set is explicitly synthetic and research-only", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.research_only, true);
  assert.ok(fixture.cases.length >= 8);
});

for (const item of fixture.cases) {
  test(`classifies ${item.id}`, () => {
    assert.equal(
      classifyV31DealDeliveryEvidence(item.evidence),
      item.expected,
    );
  });
}

test("accepted delivery evidence always blocks resend even when the outbox row remains", () => {
  assert.equal(classifyV31DealDeliveryEvidence({
    outboxPresent: true,
    telegramOutcome: "ACCEPTED",
    journalTelegramSuccess: false,
    deliveredMarkerPersisted: false,
    retryableRejection: false,
  }), "DO_NOT_RESEND_RECONCILE_LOCAL_STATE");
});

test("an outbox row without a proven send state is never enough to authorize retry", () => {
  assert.equal(classifyV31DealDeliveryEvidence({
    outboxPresent: true,
    telegramOutcome: "NOT_RECORDED",
    journalTelegramSuccess: false,
    deliveredMarkerPersisted: false,
    retryableRejection: false,
  }), "UNKNOWN_NO_AUTOMATIC_RESEND");
});

test("malformed evidence fails closed", () => {
  assert.throws(() => classifyV31DealDeliveryEvidence(null), /invalid_evidence/);
  assert.throws(() => classifyV31DealDeliveryEvidence({
    outboxPresent: true,
    telegramOutcome: "MAYBE",
    journalTelegramSuccess: false,
    deliveredMarkerPersisted: false,
    retryableRejection: false,
  }), /invalid_delivery_evidence_fields/);
});
