import test from "node:test";
import assert from "node:assert/strict";
import { deliverScheduledNotice } from "../../src/security/scheduled-delivery.mjs";

function fixture({ failRecipient } = {}) {
  const sent = [];
  const states = new Map();
  const summaries = [];
  const repository = {
    async claimDelivery(noticeId, recipientId) {
      const key = `${noticeId}:${recipientId}`;
      if (states.has(key)) return false;
      states.set(key, "claimed");
      return `lease-${recipientId}`;
    },
    async markDeliverySent(noticeId, recipientId, leaseToken, metadata) {
      states.set(`${noticeId}:${recipientId}`, "sent");
      summaries.push(["sent", recipientId, metadata.messageId]);
    },
    async markDeliveryFailed(noticeId, recipientId, leaseToken, code) {
      states.set(`${noticeId}:${recipientId}`, "failed");
      summaries.push(["failed", recipientId, code]);
    },
    async markNoticeSummary(id) { summaries.push(["summary", id]); },
  };
  const sender = {
    async send(recipientId) {
      sent.push(recipientId);
      if (recipientId === failRecipient) throw new Error("provider error");
      return { messageId: `msg-${recipientId}` };
    },
  };
  return { sent, states, summaries, repository, sender };
}

test("records delivery separately per recipient and continues after one failure", async () => {
  const f = fixture({ failRecipient: "b" });
  const result = await deliverScheduledNotice({
    notice: { id: "n1", kind: "text", text: "hello", recipients: [{ principalId: "pa", telegramId: "a" }, { principalId: "pb", telegramId: "b" }, { principalId: "pc", telegramId: "c" }] },
    repository: f.repository,
    sender: f.sender,
  });
  assert.deepEqual(f.sent, ["a", "b", "c"]);
  assert.equal(result.sent, 2);
  assert.equal(result.failed, 1);
  assert.equal(f.states.get("n1:pa"), "sent");
  assert.equal(f.states.get("n1:pb"), "failed");
  assert.equal(f.states.get("n1:pc"), "sent");
});

test("skips already claimed recipients and does not resend them", async () => {
  const f = fixture();
  f.states.set("n2:pa", "sent");
  const result = await deliverScheduledNotice({
    notice: { id: "n2", kind: "text", text: "hello", recipients: [{ principalId: "pa", telegramId: "a" }, { principalId: "pb", telegramId: "b" }] },
    repository: f.repository,
    sender: f.sender,
  });
  assert.deepEqual(f.sent, ["b"]);
  assert.equal(result.skipped, 1);
  assert.equal(result.sent, 1);
});

test("deduplicates recipient list before delivery", async () => {
  const f = fixture();
  const result = await deliverScheduledNotice({
    notice: { id: "n3", kind: "text", text: "hello", recipients: [{ principalId: "pa", telegramId: "a" }, { principalId: "pa", telegramId: "a" }] },
    repository: f.repository,
    sender: f.sender,
  });
  assert.deepEqual(f.sent, ["a"]);
  assert.equal(result.sent, 1);
});

test("rejects media notice without file id", async () => {
  const f = fixture();
  await assert.rejects(() => deliverScheduledNotice({
    notice: { id: "n4", kind: "photo", recipients: [{ principalId: "pa", telegramId: "a" }] },
    repository: f.repository,
    sender: f.sender,
  }), /requires fileId/);
});
