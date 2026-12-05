# V3.1 Gateway Result Contract — Publication Gate

**Audit date:** 2026-12-05  
**Scope:** Read-only inspection of the V3.1 wrapper and its imported MT5 gateway.  
**Purpose:** Refine the approved NEXORA publication timing decision without changing Runner behavior.

## Confirmed execution flags

The V3.1 wrapper uses:

- `os.environ.setdefault("LIVE_TRADING_ENABLE", "true")`
- `os.environ.setdefault("ALLOW_REAL_EXECUTION", "true")`

Because these use `setdefault`, an existing environment value of `false` remains false.

The gateway's pending-limit path explicitly returns `{"ok": true, "dry_run": true, ...}` when either execution flag disables real order submission. Therefore, `ok == true` alone is **not** a sufficient signal-publication gate.

## Confirmed pending-limit success contract

When both execution flags permit submission and the account passes the gateway's Demo-only check, the gateway sends an MT5 pending-order request. It treats the MT5 result as successful only for `TRADE_RETCODE_DONE` or `TRADE_RETCODE_PLACED`.

If a successful result includes an order ticket, the gateway queries the active/history order and verifies broker-stored entry price, SL, and TP against the requested values. If verification fails while the order remains active, the gateway attempts to cancel it and returns `ok: false`.

The returned result includes:
- `ok`
- `dry_run`
- `retcode`
- `order`
- `deal`
- `order_mode`
- `verification`

## Refined NEXORA publication gate

A customer signal must not be published merely because `ok == true`.

For the current pending-limit research path, a candidate may enter the NEXORA publisher only when all of the following are true:

1. `ok is true`;
2. `dry_run is exactly false`;
3. `order_mode == "PENDING_LIMIT_RESEARCH"`;
4. a non-zero broker `order` ticket is present;
5. `verification.verified is exactly true`;
6. the verification record confirms the broker-stored entry, SL, and TP matched the submitted structured candidate values;
7. the environment/source identity is explicitly permitted by the NEXORA publisher's owner-approved source policy.

Only after these conditions are satisfied may the initial customer lifecycle state be **ENTRY PENDING**. The signal is not described as filled. A broker-confirmed fill remains a separate later lifecycle event.

Any missing field, dry-run result, timeout, ambiguous result, failed verification, or absent order ticket must fail closed and produce no customer publication.

## Important limits

- This contract is specific to the inspected V3.1 pending-limit gateway path.
- It does not define canonical SP2L geometry or change the research configuration.
- It does not approve any live account source.
- It does not authorize changes to the Runner, MT5, Worker, or live routing.
- The existing Telegram message formatter remains unsuitable as a customer template until its TP label inconsistency is corrected in a separate, tested rendering layer.
