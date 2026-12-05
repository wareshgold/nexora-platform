# NEXORA Telegram Channel Operations Matrix

**Status:** Operational design; no Telegram configuration or channel was changed.
**Scope:** Persian and English public/VIP channels.
**Bot identity:** UNVERIFIED — confirm against the active Worker configuration and Telegram owner inventory before use.

## 1. Channel map

| Language | Audience | Channel | Intended role |
|---|---|---|---|
| Persian | Public | `UNVERIFIED_PUBLIC_FA_CHANNEL` | Brand education, service explanation, public updates, transparent reports, VIP onboarding |
| Persian | VIP | `UNVERIFIED_VIP_FA_CHANNEL` | Authorized signal publication and lifecycle updates, member notices, exclusive reports |
| English | Public | `UNVERIFIED_PUBLIC_EN_CHANNEL` | English equivalent of the Persian public channel |
| English | VIP | `UNVERIFIED_VIP_EN_CHANNEL` | English equivalent of the Persian VIP channel |

The four channels are two language surfaces for one service, not separate trading engines or independently generated signal sources.

## 2. Publishing policy

- Public channels do not publish actionable BUY/SELL instructions unless a separate publication policy is explicitly approved.
- VIP signal posts may only be produced from source-originated, validated events. AI may translate and format approved fields but must not invent, infer, complete, or alter trading values or issue a trade decision.
- Persian and English posts must preserve the same signal/event identity, numeric values, timestamps, status, and update sequence.
- Translation must not alter decimal separators, price values, symbol, direction, stop, target, or status semantics.
- Every signal and lifecycle update must retain a stable source event ID and a visible NEXORA reference ID.
- Corrections are new, linked updates; do not silently edit history in a way that hides a material change.
- Performance reporting must use reconciled, source-backed records and state the period, sample size, costs/limitations, and methodology. Never promise profits or imply guaranteed results.
- Demo, research, and real environments must be visibly distinguished. No research or Demo event may be represented as a live customer result.

## 3. Routing policy

| Event class | Persian public | English public | Persian VIP | English VIP |
|---|---:|---:|---:|---:|
| Brand / education / service notice | Yes | Yes | Optional member notice | Optional member notice |
| Approved public report | Yes | Yes | Yes | Yes |
| Validated VIP signal event | No | No | Yes | Yes |
| Signal lifecycle update | No | No | Yes | Yes |
| Internal error / rejected event | No | No | No | No |
| Synthetic test event | No | No | Isolated test destination only | Isolated test destination only |

No destination is considered configured until its numeric Telegram chat ID, channel type, bot administrator status, and send permission have been verified through an owner-approved read-only inspection or isolated test. Do not infer chat IDs from usernames.

## 4. Membership and access lifecycle

Target lifecycle (design only; payment provider and policy remain undecided):

1. User starts the verified official NEXORA bot (identity and username must be confirmed before launch).
2. Bot presents language choice and public-channel links.
3. User selects a VIP product and sees its terms, price, duration, renewal/cancellation rules, and risk disclosure before payment.
4. Payment confirmation must come from a trusted provider callback or a manually audited owner action—not a user-supplied screenshot or Telegram username.
5. The backend creates or updates an entitlement with an explicit start/end time and audit record.
6. Only an active entitlement for the matching language/product can receive a private invite or be approved into that VIP channel.
7. Expiry, refund, chargeback, cancellation, or manual suspension must revoke or expire access according to an approved policy.
8. All grant/revoke operations must be idempotent and auditable.

Open decisions: payment provider, currencies, prices, subscription periods, trial policy, refund policy, access grace period, and whether a member may switch language channels. Do not implement billing or automated invite issuance until these are approved.

## 5. Channel readiness checklist

For each of the four channels, record in a restricted operational inventory (never public repository if IDs are treated as sensitive operational metadata):

- Exact channel username and numeric chat ID.
- Public/private channel type.
- Bot membership and administrator status.
- Permission to publish messages and media.
- Whether invite links are managed by the bot or manually.
- Language and owner contact.
- Isolated test result and timestamp.
- Last verification date.

Never store bot tokens, webhook secrets, invite links, personal phone numbers, or customer payment details in this repository.

## 6. Acceptance gates

- All four destinations are positively identified; no username-to-ID guesswork.
- Bot can publish to isolated test destinations in both languages.
- Persian/English rendering preserves identical source values and event identity.
- Public and VIP routes are independently allowlisted.
- Unauthorized users cannot obtain or retain VIP access.
- Duplicate event delivery does not create duplicate logical posts without an explicit retry policy.
- No active production Worker, production D1 database, Telegram webhook, channel membership, or live signal route is changed by this design document.
