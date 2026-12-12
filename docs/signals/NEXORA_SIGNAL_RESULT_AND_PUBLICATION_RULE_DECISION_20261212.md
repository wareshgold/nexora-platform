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
- VIP receives a reply for every verified result, including a stop loss.
- Because each channel has its own reply target, the update source event ID
  contains the destination:
  `<original>:RESULT:v1:<destination>:<kind>[:TP<n>]`.
- The normal Outbox approval and delivery path still applies to each update.
- A destination name must match its audience: a `PUBLIC_*` channel is only
  used with audience `PUBLIC`, and a `VIP_*` channel only with `VIP`.

## 7. Open work and decisions

Work that is still missing before a live result reply can be sent:

1. Connect the Runner lifecycle events to a verified result source. Today the
   reply path accepts `SYNTHETIC` events only.
2. Add the Worker entry and `wrangler.toml` binding for the reservation and
   delivery path. Nothing calls it in a Worker yet.
3. Decide the exact reply text for each language and result kind. Section 3
   states the content: entry, target, and result together.
4. Decide who approves a result reply, and whether the owner approval of the
   original signal also covers its replies.
5. Decide the destination list: public FA/EN and VIP FA/EN are four channels,
   and each needs its own reply text.
6. Confirm the behavior for a deleted original message. Today Telegram rejects
   the send and the update stays undelivered.


