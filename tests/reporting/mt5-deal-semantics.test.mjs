import test from "node:test";
import assert from "node:assert/strict";
import { mapMt5DealSemantics } from "../../src/reporting/mt5-deal-semantics.mjs";

const enumMetadata = {
  status: "COMPLETE",
  packageVersion: "synthetic",
  constants: {
    DEAL_TYPE_BUY: 0,
    DEAL_TYPE_SELL: 1,
    DEAL_TYPE_BUY_CANCELED: 13,
    DEAL_TYPE_SELL_CANCELED: 14,
    DEAL_ENTRY_IN: 0,
    DEAL_ENTRY_OUT: 1,
    DEAL_ENTRY_INOUT: 2,
    DEAL_ENTRY_OUT_BY: 3,
    DEAL_REASON_SL: 4,
    DEAL_REASON_TP: 5,
    DEAL_REASON_SO: 6,
    DEAL_REASON_EXPERT: 3,
  },
};
const raw = {
  ticket: 900001, position_id: 7001, symbol: "XAUUSD.ecn",
  type: 0, entry: 0, reason: 3, volume: 0.01,
  profit: 0, commission: 0, swap: 0, fee: 0,
};

test("maps entry-in deal using captured enum constants, without hardcoded numeric meanings", () => {
  const result = mapMt5DealSemantics(raw, enumMetadata);
  assert.deepEqual(result, {
    status: "MAPPED_SOURCE_ENUMS",
    dealType: "BUY",
    dealEntry: "POSITION_ENTRY_OR_ADD",
    positionEffect: "POSITION_ENTRY_OR_ADD",
    dealReason: "EXPERT_ADVISOR_EXECUTION_REASON",
    positionId: 7001,
    volume: 0.01,
    positionCompletion: "NOT_DETERMINED",
    customerOutcome: "NOT_DETERMINED",
  });
});

test("maps OUT, INOUT, and OUT_BY only through captured installed-package constants", () => {
  assert.equal(mapMt5DealSemantics({ ...raw, entry: 1 }, enumMetadata).positionEffect, "POSITION_EXIT");
  assert.equal(mapMt5DealSemantics({ ...raw, entry: 2 }, enumMetadata).positionEffect, "POSITION_REVERSAL");
  assert.equal(mapMt5DealSemantics({ ...raw, entry: 3 }, enumMetadata).positionEffect, "POSITION_CLOSE_BY");
});

test("maps SL, TP, and stop-out as source reason evidence, not customer outcomes", () => {
  assert.equal(mapMt5DealSemantics({ ...raw, reason: 4 }, enumMetadata).dealReason,
    "STOP_LOSS_ACTIVATION_REASON");
  assert.equal(mapMt5DealSemantics({ ...raw, reason: 5 }, enumMetadata).dealReason,
    "TAKE_PROFIT_ACTIVATION_REASON");
  assert.equal(mapMt5DealSemantics({ ...raw, reason: 6 }, enumMetadata).dealReason,
    "STOP_OUT_REASON");
  assert.equal(mapMt5DealSemantics({ ...raw, reason: 4 }, enumMetadata).customerOutcome,
    "NOT_DETERMINED");
});

test("incomplete enum metadata and unknown values fail closed", () => {
  assert.deepEqual(mapMt5DealSemantics(raw, { ...enumMetadata, status: "PARTIAL" }),
    { status: "UNCLASSIFIED", reason: "ENUM_METADATA_INCOMPLETE" });
  assert.equal(mapMt5DealSemantics({ ...raw, entry: 99 }, enumMetadata).reason,
    "RAW_DEAL_ENUM_VALUE_UNMAPPED");
  const incomplete = { ...enumMetadata, constants: { ...enumMetadata.constants } };
  delete incomplete.constants.DEAL_ENTRY_OUT_BY;
  assert.equal(mapMt5DealSemantics(raw, incomplete).reason, "ENUM_CONSTANT_SET_INCOMPLETE");
});

test("constant collisions and invalid position evidence fail closed", () => {
  const collision = { ...enumMetadata, constants: { ...enumMetadata.constants, DEAL_ENTRY_OUT: 0 } };
  assert.equal(mapMt5DealSemantics(raw, collision).reason, "ENUM_CONSTANT_COLLISION");
  assert.equal(mapMt5DealSemantics({ ...raw, position_id: 0 }, enumMetadata).reason,
    "POSITION_ID_OR_VOLUME_INVALID");
  assert.equal(mapMt5DealSemantics({ ...raw, volume: 0 }, enumMetadata).reason,
    "POSITION_ID_OR_VOLUME_INVALID");
});

test("invalid source input is rejected", () => {
  assert.throws(() => mapMt5DealSemantics(null, enumMetadata), /raw_mt5_deal_required/);
});
