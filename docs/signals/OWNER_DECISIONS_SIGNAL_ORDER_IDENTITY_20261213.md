# OWNER DECISIONS — SIGNAL ORDER IDENTITY

**Decision date:** 2026-12-13
**Decision owner:** wareshgold@gmail.com
**Status:** RESOLVED. M1 chosen and implemented.

Source: `docs/signals/SIGNAL_ORDER_IDENTITY_AUDIT_20261213.md` section 6.
Implementation: `src/signals/v31-runner-signal-adapter.mjs` (M1 pairing).
Tests: `tests/signals/v31-runner-signal-adapter.multi-order.test.mjs`.

## Rationale (why M1)

- 99.5% of real Runner signals (711 of 715) are single-order. M1 has no
  effect on them.
- Only 4 legacy signals (Case A/B/C/D) have multiple orders per `signal_id`.
- M1 keeps a single publication per signal, matching
  `NEXORA_SIGNAL_RESULT_AND_PUBLICATION_RULE_DECISION_20261212.md`
  (one result per signal, reply to the same message).
- The second order remains in `runner_lifecycle_event_evidence` as evidence.
  Nothing is lost from the audit trail.
- M1 is the lowest-risk path to production. M2 (two signals) and M3 (attempt
  child list) can be adopted later by re-implementing only the adapter and
  the renderer, without a migration.

## D1 — Model choice (RESOLVED: M1)

- [x] **M1: one publication per signal_id, first accepted wins**
- [ ] M2: one publication per accepted order, attempt ordinal in identity
- [ ] M3: one publication per signal_id, attempts as a child list
- [ ] M4: publish only a settled geometry (wait for bar close)

## D2 — Duplicate rule for two candidates under M1 or M3

- [x] **First wins** (the first candidate that pairs with a validated
  accepted order result is the one published; later candidates stay in
  evidence)
- [ ] Newest wins
- [ ] Both merged into one message
- [ ] N/A (chose M2 or M4)

## D3 — Can a second accepted order for one signal_id reach subscribers?

- [x] **No (one entry per signal)**
- [ ] Yes (subscribers follow both entries)
- [ ] N/A

## D4 — Duplicate rule for two ORDER_RESULT under one signal_id

- [x] **Same as D2 (first wins)**
- [ ] Different: _______

## D5 — order_ticket projection for ORDER_RESULT

- [x] **Read tracked_order**
- [ ] Leave null and rely on raw JSON

## D6 — Publication query strategy

- [ ] Raise the LIMIT 5001 bound
- [x] **Page by signal group** (planned; currently the sweep runs at
  MAX_SIGNALS=200 which is far above the 715-signal file. Pagination will
  be revisited when the real Runner stream is connected.)

## D7 — Result-reply profile source for multi-order signal

- [x] **First candidate** (consistent with M1 + D2 + D4)
- [ ] Match candidate by ticket
- [ ] Per attempt
- [ ] N/A

## D8 — Replay the 4 affected signals as history and publish?

- [x] **No — they are permanent evidence only**
- [ ] Yes, backfill publishes them
- [ ] Defer

## D9 — Geometry change for same signal_id in payload

- [x] **Allowed under same payload_sha256** (M1 emits one geometry per
  signal_id; the second geometry only exists in source evidence. No second
  identity is required.)
- [ ] Requires second identity (new signal_version_id)

## Tests

Run:

    node --test tests/signals/v31-runner-signal-adapter.multi-order.test.mjs
    node --test tests/signals/v31-runner-signal-adapter.test.mjs

Expected: all pass, 0 fail, remaining todos are M2/M3/M4 (deferred models).