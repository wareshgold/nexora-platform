import test from "node:test";
import assert from "node:assert/strict";
import { createSignalDeliveryIdempotencyKey } from "../../src/signals/delivery-idempotency-key.mjs";

const base = Object.freeze({
  sourceSystem: "SP2L_V31",
  sourceVersion: "SP2L_V3_1_XAUUSD_RR4_ACT40_TRAIL40_20261101",
  sourceEventId: "SYNTH-XAU-EVENT-000001",
  destinationId: "VIP_FA",
});

test("creates a stable SHA-256 delivery key for the same source event and destination", async () => {
  const first = await createSignalDeliveryIdempotencyKey(base);
  const retry = await createSignalDeliveryIdempotencyKey({ ...base });
  assert.equal(first, retry);
  assert.match(first, /^nexora-delivery-v1:[a-f0-9]{64}$/);
});

test("creates a different key for each exact destination", async () => {
  const faVip = await createSignalDeliveryIdempotencyKey({ ...base, destinationId: "VIP_FA" });
  const enVip = await createSignalDeliveryIdempotencyKey({ ...base, destinationId: "VIP_EN" });
  const faPublic = await createSignalDeliveryIdempotencyKey({ ...base, destinationId: "PUBLIC_FA" });
  const enPublic = await createSignalDeliveryIdempotencyKey({ ...base, destinationId: "PUBLIC_EN" });
  assert.equal(new Set([faVip, enVip, faPublic, enPublic]).size, 4);
});

test("creates a different key for a different source event", async () => {
  const first = await createSignalDeliveryIdempotencyKey(base);
  const second = await createSignalDeliveryIdempotencyKey({
    ...base,
    sourceEventId: "SYNTH-XAU-EVENT-000002",
  });
  assert.notEqual(first, second);
});

test("creates a different key for a different source system or version", async () => {
  const original = await createSignalDeliveryIdempotencyKey(base);
  const otherSystem = await createSignalDeliveryIdempotencyKey({
    ...base, sourceSystem: "OTHER_APPROVED_SOURCE",
  });
  const otherVersion = await createSignalDeliveryIdempotencyKey({
    ...base, sourceVersion: "SOURCE_VERSION_2",
  });
  assert.notEqual(original, otherSystem);
  assert.notEqual(original, otherVersion);
});

test("rejects absent, empty, whitespace-padded, and non-string identity fields", async () => {
  for (const field of ["sourceSystem", "sourceVersion", "sourceEventId", "destinationId"]) {
    for (const value of [undefined, null, "", " padded ", 42]) {
      await assert.rejects(
        () => createSignalDeliveryIdempotencyKey({ ...base, [field]: value }),
        TypeError,
      );
    }
  }
  await assert.rejects(() => createSignalDeliveryIdempotencyKey(null), TypeError);
});

test("does not mutate the identity object", async () => {
  const input = { ...base };
  const before = structuredClone(input);
  await createSignalDeliveryIdempotencyKey(input);
  assert.deepEqual(input, before);
});
