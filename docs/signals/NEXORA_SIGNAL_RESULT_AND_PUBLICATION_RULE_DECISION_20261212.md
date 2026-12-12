# NEXORA Signal Result and Publication Rule — Decision Record

Date: 2026-12-12
Status: Confirmed by product owner. Implemented in code and tests on 2026-12-12.

This record states the business rule only. It does not change any contract,
migration, or runtime code.

## 1. Destination rule

| Destination | Which signals |
| --- | --- |
| VIP | All signals. No result filter. |
| Public | Only signals that reached TP1 or a higher target. |

The public channel is a results showcase, not a live signal feed. The owner
wants buyers to see the best results and be encouraged to subscribe.

## 2. Result rule

One final result is recorded for each signal. The best reached result wins.

Ranking, best first:

1. Highest reached target: TP4, then TP3, then TP2, then TP1.
2. Risk Free: break-even exit or trailing exit, when no target was reached.
3. Stop Loss: when neither a target nor Risk Free happened.

Rules:

- A reached target outranks any later Risk Free or Stop Loss event for the same
  signal. TP1 followed by a trailing exit records **TP1**.
- A later Stop Loss never overwrites a reached target.
- Risk Free outranks Stop Loss.
- Risk Free is recorded as its own result kind, not as a small profit or a loss.

## 3. What the public post shows

- The signal and its recorded result together.
- The reached target level, for example "TP2".
- Entry, target, and result, so the post is honest, not only a win count.
- Signals that reached TP1 or higher only. A Stop Loss never goes to public.

## 4. Gap against the current code

| Rule | Current code | Gap |
| --- | --- | --- |
| VIP gets all signals | `signal-publication-filter.mjs` → `VIP_ALL_SIGNALS` | None |
| Best result wins | `signal-best-outcome-resolver.mjs` picks the highest RR and ignores a later stop loss | None |
| Risk Free as a result | Resolver knows only `RR_REACHED` and `LOSS` | Need a third kind, `RISK_FREE` |
| Public on TP1 or higher | Public rule is profit above 30 pips or loss below 40 pips | Replace with `highestRrReached >= 1` |

## 5. Left to build

1. Done. `RISK_FREE` is a result kind in `signal-best-outcome-resolver.mjs` and
   in `signal-publication-filter.mjs`.
2. Done. The ranking in section 2 lives in the resolver only.
3. Done. The 30/40 pip public rule is gone; TP1 or higher is the public rule.
4. Decided by the owner on 2026-12-12: do not edit the earlier message. Send
   the update as a reply to the original signal message, and record the new
   target on that reply. Implemented in
   `src/signals/signal-result-followup.mjs` and in the Telegram Outbox sender;
   see section 6.
5. Unchanged. The daily report still keeps every verified result.

Risk Free evidence uses Runner event names that already exist:
`TRAIL_UPDATE`, `TRAILING_EXIT`, `RISK_FREE_REACHED`, `RISK_FREE_FINAL_EXIT`. A
risk-free event counts only when its verified result pips are zero or positive.
No new Runner event was added.

Test counts after the change: `node --test tests/` gives 642 pass, 0 fail.

## 6. Result update delivery (reply, never edit)

The original signal message is the record of the entry. It is never edited.

- A result update is a new immutable Outbox event. Its source event ID is
  `<original>:RESULT:v1:<kind>[:TP<n>]`, so TP1 and TP2 are separate updates.
- The update payload stores the reply target (`replyToMessageId`,
  `replyToChatId`) and the recorded result (`kind`, target level, pips,
  pip convention, evidence refs).
- The reply target comes from the original delivery in the same destination.
  It must be `SENT` and must hold a `telegram_message_id`; otherwise the update
  is not reserved and the reason is `ORIGINAL_SIGNAL_NOT_SENT_TO_DESTINATION`.
- The sender posts with `reply_parameters.message_id`. It never calls
  `editMessageText`. If the reply target chat differs from the destination
  chat, the send stops with `outbox_reply_chat_mismatch`.
- If the original message no longer exists, Telegram rejects the send. The
  update is then not posted as an orphan message.
- The verified-result path calls the reply module in one place:
  `reserveResultReplies` in `verified-result-reply-reservation.mjs`. It
  resolves the best result, applies the publication filter, and reserves one
  reply per destination. The caller names each destination and its audience
  (`PUBLIC` or `VIP`); the filter decides who qualifies. Other pairs return the
  filter reason. The preview module stays read-only and never writes to D1.
- An event states its data class. `SYNTHETIC` events come from fixtures and
  `RUNNER_LIFECYCLE` events come from stored Runner evidence with a
  `sourceRef`. Any other data class is rejected before a write.
- VIP receives a reply for every verified result, including a stop loss.
- Because each channel has its own reply target, the update source event ID
  contains the destination:
  `<original>:RESULT:v1:<destination>:<kind>[:TP<n>]`.
- The normal Outbox approval and delivery path still applies to each update.
- A destination name must match its audience: a `PUBLIC_*` channel is only
  used with audience `PUBLIC`, and a `VIP_*` channel only with `VIP`.

## 7. Owner decisions of 2026-12-12

All six open items are now decided. The owner answered them in order:

1. **Runner link: yes, read-only.** Connect the stored Runner events to the
   reply path without changing or loading the Runner. The reply path now reads
   `runner_lifecycle_event_evidence` and never writes to it. No Runner event was
   added. The Runner signal id and the published signal id are different
   namespaces, so the caller states the link (see section 8).
2. **Worker entry and binding: yes.** Added
   `src/diagnostics/result-reply-worker.mjs` and
   `wrangler.result-reply.toml`. Nothing is deployed and no migration is
   applied.
3. **Reply text: first wording now.** Section 8 gives the first wording. It
   can change later; only `signal-result-reply-text.mjs` builds the text.
4. **Approval: not required.** Recording a result and sending its reply needs
   no owner approval. The result reply gets a durable automatic authorization;
   the original signal keeps its own manual approval.
5. **Destinations: four channels, own text, same format.** `PUBLIC_FA`,
   `PUBLIC_EN`, `VIP_FA`, `VIP_EN` each get their own reply text in the same
   four-line format.
6. **Deleted original message: keep the current behavior.** Telegram rejects
   the reply, the delivery is recorded as failed, and no orphan message is
   posted.

## 8. Runner result source and reply text

Read-only source (`src/signals/runner-result-reply-source.mjs`):

- It reads stored events for the linked signal only. It does not contact the
  Runner and adds no load to it.
- Only `TRAIL_UPDATE`, `TRAILING_EXIT`, `RISK_FREE_REACHED`, and
  `RISK_FREE_FINAL_EXIT` can become a result. Every other Runner event is
  returned as unclassified with a reason.
- The result pips and the pip convention must come from the stored source
  record. A record without both fields stays `UNKNOWN` and reserves no reply.
  The reply path does not calculate pips.
- The caller supplies the link: one published `sourceEventId` and one Runner
  `signal_id` per signal. Without an approved mapping, the two ids stay
  separate.

The Admin route `POST /admin/api/signals/results/replies/reserve` takes
`{ serverNamespace, accountFingerprint, signals: [{ sourceEventId, runnerSignalId }] }`,
needs the owner permission `signals:results:reserve`, and reserves the replies.
It does not send. The existing Outbox delivery route sends each reply with
`reply_parameters.message_id`.

First reply text, one text per channel, same format for both languages:

```
XAUUSD | Signal result
Result: TP2
Pips: +400
Signal ID: <published signal id>
```

FA uses the same four lines with FA labels. A Risk Free result shows
"Risk free (no loss)"; a stop loss shows "Stop loss". The text is plain text,
so no channel needs HTML escaping.

## 9. Automatic sweep

`src/signals/result-reply-sweep.mjs` reserves replies for the stored Runner
signals of one account. It links a Runner signal id to a published signal only
when the publication `source_event_id` is exactly the same string. A Runner
signal without exactly one published match stays unlinked and reserves nothing.

`result-reply-worker.mjs` runs this sweep on its scheduled trigger when both
`RESULT_REPLY_SERVER_NAMESPACE` and `RESULT_REPLY_ACCOUNT_FINGERPRINT` are set.
With `RESULT_REPLY_AUTO_DELIVER = "true"` it also sends up to 20 reserved
replies per run. Without it, the run only reserves.

The whole path is proven by tests with stored Runner evidence and a mock
Telegram: reserve, automatic authorization, send as a reply
(`reply_parameters.message_id`), and record `SENT`. No test edits an earlier
message and no code calls `editMessageText`.

## 10. Pips and targets from price (owner decision 2026-12-12)

- **Pip rule:** 10 points of gold is 1 pip. One point is 0.01 USD, so one pip
  is 0.10 USD. A move from 3000.00 to 3001.00 is 10 pips. The convention id is
  `XAUUSD_PIP_0_1` and lives in `gold-pip-convention.mjs`.
- **A target comes from price.** The CANDIDATE record of the same signal gives
  Entry, SL, and TP. The RR1-RR4 prices follow from those levels, and a
  recorded price at or past a target records that target. TP1 therefore records
  `RR_REACHED` level 1 with the pips of the RR1 price.
- **Risk Free from price.** A trailing price at or past the entry, with no
  target reached, records `RISK_FREE` with 0 pips: no target, no loss.
- **Fail closed.** Without a projectable CANDIDATE record, a trailing price
  cannot be a result. The event stays unclassified with
  `RUNNER_RESULT_PRICE_MISSING`, `RUNNER_RESULT_PIPS_NOT_IN_SOURCE_RECORD`, or
  `TRAILING_PRICE_BELOW_ENTRY`.
- A record that carries its own `result_pips` and `pip_convention_id` keeps
  them and needs no projection.

## 11. Signal publication from the Runner

`src/signals/runner-signal-publication.mjs` publishes a new signal from stored
Runner evidence. It reads D1 read-only and sends nothing by itself.

- Only a valid `CANDIDATE` with one accepted, ticket-backed, demo order result
  becomes a signal. The existing V3.1 adapter decides that.
- The initial message is the existing Persian and English renderer format, with
  Entry, Stop Loss, and RR1-RR4 prices from Entry/SL/TP.
- One Outbox event is reserved per destination, named
  `<runnerSignalId>:SIGNAL:v1:<destination>`, because each channel has its own
  text and a reply must reply to its own channel message.
- VIP receives every signal. The public channel receives no initial signal: it
  is a results showcase.
- Repeating a run reserves nothing new. The same source event id gives the same
  event and delivery.

When a target is reached, the sweep sends a reply in each VIP channel. The
public channel has no original message, so its first post is a standalone result
post with the result and the pips. No code calls `editMessageText`.

The scheduled run does this in order:

1. publish new accepted signals to VIP,
2. reserve the result replies,
3. send the reserved messages when `RESULT_REPLY_AUTO_DELIVER` is `true`.

`RESULT_REPLY_AUTO_PUBLISH = "false"` skips step 1.

## 12. One delivery route

`createNexoraWorker` mounts the Outbox delivery route once, whatever
combination of opt-ins is on. A result reply is authorized automatically, and
another payload keeps the caller's manual approver.


