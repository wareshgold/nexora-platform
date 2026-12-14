# Tehran gold reporting period windows

Implementation: `src/reporting/tehran-gold-reporting-windows.mjs`.

The module implements only the owner-confirmed calendar boundaries:
- Daily: the most recently completed Tehran calendar day, ending at 00:00 `Asia/Tehran`.
- Weekly: Monday 00:00 through Friday 24:00 Tehran, represented as an exclusive Saturday 00:00 boundary.
- Saturday and Sunday are not included in the weekly interval.

It uses the runtime IANA timezone database through `Intl.DateTimeFormat` to convert local-midnight boundaries to UTC. The functions accept an explicit as-of instant and return immutable UTC interval boundaries plus local date labels.

This is calendar-window logic only. It does not interpret MT5 history timestamps, claim source completeness, reconstruct positions, calculate pips/P&L, finalize a report, schedule a job, or publish anything. The MT5 deal-history time basis remains a separate unresolved prerequisite; callers must not pass raw MT5 timestamps as if they were UTC until independently verified.
