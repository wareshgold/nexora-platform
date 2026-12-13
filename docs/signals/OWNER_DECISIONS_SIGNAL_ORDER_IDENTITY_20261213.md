# OWNER DECISIONS - SIGNAL_ORDER_IDENTITY

Status: TEMPLATE - fill in D1-D9 choices before any production code change
that touches multi-order handling.

Source: docs/signals/SIGNAL_ORDER_IDENTITY_AUDIT_20261213.md section 6.
Baseline tests already pin CURRENT behavior (quarantine) in:
tests/signals/v31-runner-signal-adapter.multi-order.test.mjs

## D1 - Model choice (BLOCKS EVERYTHING ELSE)

- [ ] M1: one publication per signal_id, first accepted wins
- [ ] M2: one publication per accepted order, attempt ordinal in identity
- [ ] M3: one publication per signal_id, attempts as a child list
- [ ] M4: publish only a settled geometry (wait for bar close)

Rationale: _______

## D2 - Duplicate rule for two candidates under M1 or M3

- [ ] First wins
- [ ] Newest wins
- [ ] Both merged into one message
- [ ] N/A (chose M2 or M4)

## D3 - Can a second accepted order for one signal_id reach subscribers?

- [ ] No (one entry per signal)
- [ ] Yes (subscribers follow both entries)
- [ ] N/A

## D4 - Duplicate rule for two ORDER_RESULT under one signal_id

- [ ] Same as D2
- [ ] Different: _______

## D5 - order_ticket projection for ORDER_RESULT

- [ ] Read tracked_order
- [ ] Leave null and rely on raw JSON

## D6 - Publication query strategy

- [ ] Raise the LIMIT 5001 bound
- [ ] Page by signal group

## D7 - Result-reply profile source for multi-order signal

- [ ] First candidate
- [ ] Match candidate by ticket
- [ ] Per attempt
- [ ] N/A

## D8 - Replay the 4 affected signals as history and publish?

- [ ] No, they are permanent evidence only
- [ ] Yes, backfill publishes them
- [ ] Defer

## D9 - Geometry change for same signal_id in payload

- [ ] Allowed under same payload_sha256 (documented)
- [ ] Requires second identity (new signal_version_id)

## After D1-D9 are filled

Run: node --test tests/signals/v31-runner-signal-adapter.multi-order.test.mjs

Each todo item corresponding to the chosen model becomes the specification
for the production code change. Existing baseline tests that assert
QUARANTINED must be removed or converted to the approved model behavior.