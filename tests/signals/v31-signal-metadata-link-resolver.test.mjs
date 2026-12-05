import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { resolveV31SignalMetadataLink } from "../../src/signals/v31-signal-metadata-link-resolver.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(
  here,
  "../fixtures/signals/v31-signal-metadata-link-fixtures.json",
);
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));

test("metadata link resolver fixtures are synthetic and non-canonical", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.canonical, false);
  assert.equal(fixture.cases.length, 9);
  assert.equal(new Set(fixture.cases.map((item) => item.id)).size, 9);
});

for (const item of fixture.cases) {
  test(`metadata resolver: ${item.id}`, () => {
    const actual = resolveV31SignalMetadataLink(
      item.linked_order_ids,
      item.metadata,
    );
    assert.equal(actual.disposition, item.expected_disposition);
    assert.equal(actual.reason, item.expected_reason);
    assert.equal(actual.publishNotification, false);
    if (item.expected_signal_id) {
      assert.equal(actual.sourceSignalId, item.expected_signal_id);
    }
  });
}

test("multiple metadata records quarantine even when they name the same signal", () => {
  const actual = resolveV31SignalMetadataLink(
    [7001, 7002],
    {
      "7001": { signal_id: "sig-A" },
      "7002": { signal_id: "sig-A" },
    },
  );
  assert.equal(actual.disposition, "QUARANTINED");
  assert.equal(actual.reason, "MULTIPLE_SIGNAL_METADATA_RECORDS");
});

test("resolver never selects the first candidate from ambiguous metadata", () => {
  const first = resolveV31SignalMetadataLink(
    [7001, 7002],
    {
      "7001": { signal_id: "sig-A" },
      "7002": { signal_id: "sig-B" },
    },
  );
  const reversed = resolveV31SignalMetadataLink(
    [7002, 7001],
    {
      "7001": { signal_id: "sig-A" },
      "7002": { signal_id: "sig-B" },
    },
  );
  assert.equal(first.disposition, "QUARANTINED");
  assert.equal(reversed.disposition, "QUARANTINED");
  assert.equal(first.reason, reversed.reason);
});
