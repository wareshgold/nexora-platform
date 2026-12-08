import { createHash } from "node:crypto";
import { validateMt5CollectorSnapshot } from "./mt5-history-collector-snapshot-adapter.mjs";

function blocked(code, details = {}) {
  return {
    state: code,
    historySnapshotComplete: false,
    timestampBasisVerified: false,
    blockers: [code, "REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS"],
    ...details,
  };
}
function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function stableJson(value) {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (isRecord(value)) {
    return "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + stableJson(value[key])).join(",") + "}";
  }
  return JSON.stringify(value);
}
function snapshotRows(snapshot) {
  const rows = new Map();
  for (const raw of snapshot.rawExports) {
    const envelope = JSON.parse(raw.content);
    for (const row of envelope.rows) {
      const identity = String(row.ticket);
      const payload = stableJson(row);
      if (rows.has(identity) && rows.get(identity) !== payload) {
        return { error: "BLOCKED_DUPLICATE_IDENTITY_CONFLICT" };
      }
      rows.set(identity, payload);
    }
  }
  return { rows };
}
function snapshotDigest(snapshot) {
  const entries = snapshot.manifest.exports
    .map((item) => [item.name, item.sha256])
    .sort((a, b) => a[0].localeCompare(b[0]));
  const boundEvidence = {
    snapshotId: snapshot.manifest.snapshotId,
    snapshotCreatedAtUtc: snapshot.manifest.snapshotCreatedAtUtc,
    account: snapshot.manifest.account,
    scope: snapshot.manifest.scope,
    exports: entries,
  };
  return createHash("sha256").update(stableJson(boundEvidence), "utf8").digest("hex");
}
function validUtcInstant(value) {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) &&
    new Date(parsed).toISOString().replace(/\.000Z$/, "Z") === value;
}
function sameScope(a, b) {
  return stableJson({
    account: a.manifest.account,
    scope: a.manifest.scope,
  }) === stableJson({
    account: b.manifest.account,
    scope: b.manifest.scope,
  });
}

/**
 * Compare two immutable collector snapshots for the same account and exact
 * XAUUSD interval. This detects observed differences only; repeated retrieval
 * is not proof that the API population is complete or stable.
 */
export function compareMt5HistorySnapshots({ previousSnapshot, currentSnapshot } = {}) {
  if (!isRecord(previousSnapshot) || !isRecord(currentSnapshot) ||
      !isRecord(previousSnapshot.manifest) || !isRecord(currentSnapshot.manifest) ||
      !Array.isArray(previousSnapshot.rawExports) || !Array.isArray(currentSnapshot.rawExports)) {
    return blocked("BLOCKED_INVALID_SNAPSHOT_PAIR");
  }

  const previousValidation = validateMt5CollectorSnapshot(previousSnapshot);
  const currentValidation = validateMt5CollectorSnapshot(currentSnapshot);
  if (previousValidation.state !== "STRUCTURALLY_COVERED_UNATTESTED" ||
      currentValidation.state !== "STRUCTURALLY_COVERED_UNATTESTED") {
    return blocked("BLOCKED_SNAPSHOT_STRUCTURE_INVALID", {
      previousState: previousValidation.state,
      currentState: currentValidation.state,
    });
  }

  const previousManifest = previousSnapshot.manifest;
  const currentManifest = currentSnapshot.manifest;
  if (!sameScope(previousSnapshot, currentSnapshot)) {
    return blocked("BLOCKED_SNAPSHOT_SCOPE_MISMATCH");
  }
  if (typeof previousManifest.snapshotId !== "string" ||
      typeof currentManifest.snapshotId !== "string" ||
      !previousManifest.snapshotId || !currentManifest.snapshotId ||
      previousManifest.snapshotId === currentManifest.snapshotId) {
    return blocked("BLOCKED_SNAPSHOT_ID_REUSE_OR_MISSING");
  }
  if (!validUtcInstant(previousManifest.snapshotCreatedAtUtc) ||
      !validUtcInstant(currentManifest.snapshotCreatedAtUtc)) {
    return blocked("BLOCKED_SNAPSHOT_TIME_INVALID");
  }
  const previousTime = Date.parse(previousManifest.snapshotCreatedAtUtc);
  const currentTime = Date.parse(currentManifest.snapshotCreatedAtUtc);
  if (currentTime <= previousTime) {
    return blocked("BLOCKED_SNAPSHOT_ORDER_INVALID");
  }

  const previous = snapshotRows(previousSnapshot);
  const current = snapshotRows(currentSnapshot);
  if (previous.error || current.error) {
    return blocked("BLOCKED_DUPLICATE_IDENTITY_CONFLICT");
  }

  const added = [];
  const removed = [];
  const changed = [];
  for (const [ticket, payload] of current.rows) {
    if (!previous.rows.has(ticket)) added.push(ticket);
    else if (previous.rows.get(ticket) !== payload) changed.push(ticket);
  }
  for (const ticket of previous.rows.keys()) {
    if (!current.rows.has(ticket)) removed.push(ticket);
  }

  const hasAdded = added.length > 0;
  const hasRemoved = removed.length > 0;
  const hasChanged = changed.length > 0;
  let classification = "UNCHANGED_OBSERVED_POPULATION";
  if (hasAdded && !hasRemoved && !hasChanged) classification = "ADDITIONS_OBSERVED";
  else if (!hasAdded && hasRemoved && !hasChanged) classification = "REMOVALS_OBSERVED";
  else if (!hasAdded && !hasRemoved && hasChanged) classification = "PAYLOAD_CHANGES_OBSERVED";
  else if (hasAdded || hasRemoved || hasChanged) classification = "MIXED_CHANGES_OBSERVED";

  const blockers = ["REPEATED_RETRIEVAL_DOES_NOT_ATTEST_SOURCE_COMPLETENESS"];
  if (hasAdded) blockers.push("NEW_DEAL_IDENTITIES_OBSERVED_REVIEW_LATE_HISTORY_OR_POPULATION_CHANGE");
  if (hasRemoved) blockers.push("PREVIOUS_DEAL_IDENTITIES_MISSING_REVIEW_SOURCE_REVISION_OR_QUERY_VARIANCE");
  if (hasChanged) blockers.push("EXISTING_DEAL_PAYLOAD_CHANGED_REVIEW_BROKER_CORRECTION_OR_SOURCE_VARIANCE");

  return {
    state: "REPEATED_SNAPSHOT_COMPARISON_UNATTESTED",
    classification,
    historySnapshotComplete: false,
    timestampBasisVerified: false,
    previousSnapshotId: previousManifest.snapshotId,
    currentSnapshotId: currentManifest.snapshotId,
    previousSnapshotDigest: snapshotDigest(previousSnapshot),
    currentSnapshotDigest: snapshotDigest(currentSnapshot),
    previousCreatedAtUtc: previousManifest.snapshotCreatedAtUtc,
    currentCreatedAtUtc: currentManifest.snapshotCreatedAtUtc,
    previousUniqueDealCount: previous.rows.size,
    currentUniqueDealCount: current.rows.size,
    addedDealCount: added.length,
    removedDealCount: removed.length,
    changedDealPayloadCount: changed.length,
    blockers,
  };
}
