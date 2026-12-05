import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import {
  classifyTelegramSendResponse,
  telegramMessageIdentityKey,
  classifyLateTelegramSuccess,
  classifyTelegramMessageIdentityClaim,
} from "../../src/signals/telegram-send-response-evidence.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixturePath = resolve(here, "../fixtures/signals/telegram-send-response-evidence-fixtures.json");
const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
const payloadSha256 = "a".repeat(64);
const contexts = {
  VALID: { attemptId: "attempt-fa-001", deliveryId: "delivery-fa-001", destinationKey: "VIP_FA", expectedChatId: -1005762786145, expectedChatType: "channel", payloadSha256 },
  VALID_EN: { attemptId: "attempt-en-001", deliveryId: "delivery-en-001", destinationKey: "VIP_EN", expectedChatId: -1006020687950, expectedChatType: "channel", payloadSha256 },
};

function hydrate(input) {
  return {
    ...input,
    attemptContext: input.attemptContext ? contexts[input.attemptContext] : undefined,
  };
}

test("fixture set is synthetic and research-only", () => {
  assert.equal(fixture.synthetic_only, true);
  assert.equal(fixture.research_only, true);
  assert.ok(fixture.cases.length >= 16);
});

for (const item of fixture.cases) {
  test(`classifies Telegram response: ${item.id}`, () => {
    const result = classifyTelegramSendResponse(hydrate(item.input));
    assert.equal(result.outcome, item.expected);
    if (item.id === "flood_control_retry_after") assert.equal(result.retryAfterSeconds, 17);
    if (item.id === "unknown_error_code_not_retry_policy") assert.equal(result.retryAfterSeconds, null);
  });
}

test("accepted response binds all identity fields to the exact attempt context", () => {
  const result = classifyTelegramSendResponse(hydrate(fixture.cases[0].input));
  assert.deepEqual(result.identity, {
    attemptId: "attempt-fa-001",
    deliveryId: "delivery-fa-001",
    destinationKey: "VIP_FA",
    payloadSha256,
    chatId: -1005762786145,
    messageId: 501,
    chatType: "channel",
    date: 1796457600,
  });
});

test("message identity is composite by chat; same message ID in different chats is distinct", () => {
  assert.equal(telegramMessageIdentityKey(-1005762786145, 501), "-1005762786145:501");
  assert.notEqual(
    telegramMessageIdentityKey(-1005762786145, 501),
    telegramMessageIdentityKey(-1006020687950, 501),
  );
  assert.throws(() => telegramMessageIdentityKey(-1005762786145, 0), /invalid_telegram_message_identity/);
});

test("late success is only a candidate when durable context and exact attempt identity match", () => {
  const responseClassification = classifyTelegramSendResponse(hydrate(fixture.cases[0].input));
  assert.equal(classifyLateTelegramSuccess({
    deliveryStatus: "UNKNOWN", deliveryId: "delivery-fa-001",
    currentAttemptId: "attempt-fa-001", attemptId: "attempt-fa-001",
    attemptState: "EXPIRED_UNKNOWN", newerAttemptExists: false,
    durableAttemptContext: true, responseClassification, conflictingEvidence: false,
  }), "RECONCILE_CANDIDATE");
});

test("missing attempt context cannot reconcile a late response", () => {
  const responseClassification = classifyTelegramSendResponse(hydrate(fixture.cases[14].input));
  assert.equal(classifyLateTelegramSuccess({
    deliveryStatus: "UNKNOWN", deliveryId: "delivery-fa-001",
    currentAttemptId: "attempt-fa-001", attemptId: "attempt-fa-001",
    attemptState: "EXPIRED_UNKNOWN", newerAttemptExists: false,
    durableAttemptContext: false, responseClassification, conflictingEvidence: false,
  }), "DEFERRED");
});

test("late response from a different or superseded attempt is quarantined", () => {
  const responseClassification = classifyTelegramSendResponse(hydrate(fixture.cases[0].input));
  const base = {
    deliveryStatus: "UNKNOWN", deliveryId: "delivery-fa-001",
    currentAttemptId: "attempt-fa-002", attemptId: "attempt-fa-001",
    attemptState: "EXPIRED_UNKNOWN", newerAttemptExists: true,
    durableAttemptContext: true, responseClassification, conflictingEvidence: false,
  };
  assert.equal(classifyLateTelegramSuccess(base), "QUARANTINED");
});

test("conflicting evidence is quarantined, not resolved by arrival order", () => {
  const responseClassification = classifyTelegramSendResponse(hydrate(fixture.cases[0].input));
  assert.equal(classifyLateTelegramSuccess({
    deliveryStatus: "UNKNOWN", deliveryId: "delivery-fa-001",
    currentAttemptId: "attempt-fa-001", attemptId: "attempt-fa-001",
    attemptState: "AMBIGUOUS", newerAttemptExists: false,
    durableAttemptContext: true, responseClassification, conflictingEvidence: true,
  }), "QUARANTINED");
});

test("invalid transport inputs fail closed", () => {
  assert.throws(() => classifyTelegramSendResponse(null), /invalid_input/);
  assert.throws(() => classifyTelegramSendResponse({ httpStatus: 200, bodyComplete: "yes" }), /invalid_transport_fields/);
});

test("classifier exposes no sender, retry, or persistence side-effect interface", () => {
  assert.deepEqual(Object.keys(classifyTelegramSendResponse(hydrate(fixture.cases[0].input))).sort(),
    ["identity", "outcome", "reason", "retryAfterSeconds"].sort());
});

test("same chat/message claimed again by the same attempt is idempotent", () => {
  const identity = { chatId: -1005762786145, messageId: 501, deliveryId: "delivery-fa-001", attemptId: "attempt-fa-001" };
  assert.equal(classifyTelegramMessageIdentityClaim(identity, [identity]), "IDEMPOTENT_DUPLICATE");
});

test("same chat/message claimed by another delivery is quarantined", () => {
  const identity = { chatId: -1005762786145, messageId: 501, deliveryId: "delivery-fa-002", attemptId: "attempt-fa-002" };
  const existing = [{ chatId: -1005762786145, messageId: 501, deliveryId: "delivery-fa-001", attemptId: "attempt-fa-001" }];
  assert.equal(classifyTelegramMessageIdentityClaim(identity, existing), "QUARANTINED");
});

test("same message ID in a different chat is a distinct identity claim", () => {
  const identity = { chatId: -1006020687950, messageId: 501, deliveryId: "delivery-en-001", attemptId: "attempt-en-001" };
  const existing = [{ chatId: -1005762786145, messageId: 501, deliveryId: "delivery-fa-001", attemptId: "attempt-fa-001" }];
  assert.equal(classifyTelegramMessageIdentityClaim(identity, existing), "NEW_IDENTITY");
});

test("normalized classifier output does not retain response text or credentials", () => {
  const body = {
    ok: true,
    result: {
      message_id: 509,
      chat: { id: -1005762786145, type: "channel" },
      date: 1796457600,
      text: "PRIVATE_SIGNAL_PAYLOAD_SHOULD_NOT_BE_RETAINED",
    },
    bot_token: "SECRET_TOKEN_SHOULD_NOT_BE_RETAINED",
  };
  const result = classifyTelegramSendResponse({
    httpStatus: 200, bodyComplete: true, body, attemptContext: contexts.VALID,
  });
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("PRIVATE_SIGNAL_PAYLOAD_SHOULD_NOT_BE_RETAINED"), false);
  assert.equal(serialized.includes("SECRET_TOKEN_SHOULD_NOT_BE_RETAINED"), false);
});
