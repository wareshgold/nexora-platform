# NEXORA MT5 Version-Pinned Read-Only History Probe Protocol

Date: 2026-12-09  
Status: DESIGN ONLY — NOT AUTHORIZATION TO CONNECT, COLLECT, OR ACCESS THE ACTIVE TERMINAL  
Scope: XAUUSD deal-history query semantics and diagnostic count comparison

## 1. Objective

Define a reproducible, version-pinned empirical protocol for observing the exact installed MetaTrader5 Python package and terminal behavior without changing trade state or promoting undocumented behavior into canonical reporting rules.

The probe is intended to gather evidence about:
- whether `history_deals_total(date_from, date_to)` and `history_deals_get(date_from, date_to)` agree for identical request bounds;
- repeatability of their results over repeated read-only retrievals;
- the observed relationship between raw `time` / `time_msc` fields and independently recorded event/server-time references;
- upper-bound behavior only where an already-existing deal can be independently established at the exact candidate boundary.

The probe cannot, by itself, prove that the broker/terminal source has no common omission, no undocumented cap, or no late corrections.

## 2. Mandatory safety preconditions

This protocol does not authorize an MT5 connection. A separate explicit operator approval is required before execution.

If approved:
- use a dedicated research terminal instance and data directory, separate from the active Runner terminal;
- prefer read-only/investor credentials and verify that trade actions are unavailable;
- do not run an EA, script, or Runner in the research terminal;
- do not call any order, position mutation, or trade execution API;
- do not use the active Runner terminal, its process, its files, or its locked HCC history files;
- do not copy, rename, delete, repair, or otherwise manipulate the active terminal's history database;
- do not create a trade to manufacture a timestamp or boundary fixture;
- stop if the dedicated terminal cannot be isolated from the active Runner or if the account/server identity differs from the approved scope.

The current collector itself uses only initialization, identity/symbol reads, deal-history reads, and shutdown. The probe harness must preserve this read-only surface and must not import any trading helper.

## 3. Version and source identity lock

Capture these values before the first API request and include them in every observation bundle:

| Field | Required evidence |
|---|---|
| Broker server namespace | Exact server string returned by account info |
| Account identity | HMAC/SHA-256 privacy-safe fingerprint; never raw login |
| Terminal executable | Exact path, file version, file size, SHA-256 |
| Terminal runtime | `terminal_info().build`, connected state |
| Python runtime | Full `sys.version`, implementation, architecture |
| MetaTrader5 package | `mt5.__version__` and installed distribution version; record mismatch if they differ |
| Collector source | Git commit SHA and SHA-256 of the exact collector file |
| Probe source | Git commit SHA and SHA-256 of the exact probe harness |
| Symbol | Exact broker symbol name, including suffix |
| Clock reference | UTC capture timestamp and separately observed broker terminal clock, with provenance |

No password, investor password, account login, API key, bot token, or credential-bearing environment value may enter the evidence file.

Any change to terminal build, executable hash, Python runtime, package version, collector hash, probe hash, server namespace, or account fingerprint creates a distinct evidence cohort. Do not combine cohorts as if they were one runtime.

## 4. Count comparison procedure

For one bounded interval no longer than the collector's current eight-day limit:

1. Construct `date_from` and `date_to` once as timezone-aware UTC datetimes from the approved integer epoch-second bounds.
2. Pass those exact same datetime objects to `history_deals_get(date_from, date_to)` and `history_deals_total(date_from, date_to)`. Do not reconstruct or normalize one call's bounds independently.
3. Capture a UTC observation timestamp immediately after each call.
4. Preserve the raw API result population count from `len(history_deals_get_result)` before symbol filtering.
5. Preserve the integer `history_deals_total` result and calculate `difference = history_deals_total - len(history_deals_get_result)`.
6. Capture `last_error()` immediately when either API returns `None`; never coerce `None` to zero or an empty list.
7. Treat booleans, floats, strings, negative integers, and other non-integer count values as invalid evidence.
8. Repeat the exact same interval at least three times, recording each call's timestamps, raw counts, returned total, error state, and result digest.

Interpretation:
- A match is an internal count-consistency observation only.
- A mismatch is a hard blocker for downstream snapshot use and requires quarantine/review.
- API error, invalid value, or unavailable method is an incomplete diagnostic; it is not a match.
- A match does not prove source completeness, absence of shared omission, absence of truncation, or absence of late corrections.
- No query limit, page size, pagination behavior, or upper-bound convention may be inferred from equal counts.

## 5. Timestamp-basis observation

Do not use a newly created trade.

Select only an already-existing deal for which an independent, trustworthy event-time reference is available. Suitable evidence must be independently captured and must not be generated by converting the same MT5 `time` value under test.

For that same deal, preserve:
- deal ticket and position identifier only inside the protected raw evidence bundle; redact them from ordinary summaries where unnecessary;
- raw `time` and `time_msc` exactly as returned;
- the independent event-time reference, its timezone, source, capture time, and uncertainty;
- the contemporaneous broker terminal/server clock observation and provenance;
- terminal build, package version, and exact query request bounds.

Do not assume that a bar/tick timestamp rule applies to deal fields. Do not convert `time` or `time_msc` into UTC or Tehran time during the probe. The reviewer may compare candidate interpretations in a separate analysis, but the raw export must remain unchanged and the selected interpretation must not be written into canonical configuration without separate source review.

One observation is not enough to establish a historical server-offset series or DST behavior. If historical conversion is required, evidence must cover every relevant server-offset regime in the reporting period.

## 6. Upper-bound behavior

The official Python history-deal documentation reviewed for this project does not specify upper-bound inclusivity or precision.

Therefore:
- do not label the API half-open or closed by assumption;
- do not use synthetic deals as proof of broker behavior;
- only test a boundary if an already-existing deal can be independently established at the exact candidate boundary;
- query the adjacent intervals using identical request construction and preserve both raw result sets;
- record whether the boundary deal appears in the left interval, right interval, both, or neither;
- repeat under the same version-pinned runtime;
- keep the result as an observed behavior for that exact runtime, not a universal API guarantee.

If no exact-boundary deal exists, the boundary question remains unresolved.

## 7. Repeatability and late-history observations

Capture the same interval at three or more observation times separated by a documented delay. For every capture:
- preserve the exact request bounds and timezone-aware representation;
- preserve raw result bytes, byte length, SHA-256, API row count, filtered XAUUSD count, quarantined rows, and count diagnostic;
- compare stable namespaced deal identities and full payload digests;
- report additions, removals, changed payloads, and unchanged populations separately.

An unchanged population across repeats does not prove that the source consistently returned every eligible record. A changed population may reflect late history, broker corrections, or retrieval variance; it must not be silently merged.

## 8. Deterministic acceptance outcomes

| Observation | Disposition |
|---|---|
| `history_deals_total` equals raw `history_deals_get` count in every repeat | Count-consistent for this exact runtime and interval; source completeness remains unverified |
| Any count mismatch | Block candidate snapshot; preserve both results; investigate |
| API error, invalid count, or missing count API | Diagnostic incomplete; no successful count comparison |
| Repeated count or payload changes | Snapshot unstable; preserve each capture separately |
| Independent deal-time reference unavailable | Timestamp basis remains unverified |
| No deal exactly at candidate boundary | Upper-bound semantics remain unresolved |
| Exact runtime identity changes | Start a new evidence cohort |

No outcome in this table can set `historySnapshotComplete=true` or `historyTimeBasisVerified=true` by itself.

## 9. Evidence bundle layout

The approved run should produce an immutable directory with:
- `runtime.json`: terminal, package, Python, OS/architecture, server namespace, privacy-safe account fingerprint;
- `source-manifest.json`: collector/probe commit and hashes, exact symbol, scope, and request plan;
- `observations/`: one raw JSON response pair per repeat, including API errors and count diagnostics;
- `timestamp-reference.json`: independent event-time and server-clock provenance, if available;
- `repeatability.json`: deterministic identity/payload comparison outputs;
- `SHA256SUMS`: hashes for every evidence file.

Do not include credentials or raw login. Restrict access to the raw deal identifiers and account fingerprint.

## 10. Review gates

The result must be reviewed separately for:
1. runtime identity integrity;
2. request-bound identity and timezone representation;
3. raw count consistency;
4. repeatability and late-history changes;
5. independent timestamp reference quality;
6. upper-bound evidence, if an exact-boundary fixture existed;
7. remaining source completeness and truncation uncertainty.

A successful probe may support only a narrow, version-specific empirical statement. It does not automatically change the collector's `UNVERIFIED_PRESERVE_RAW` label, the structural validator's `STRUCTURALLY_COVERED_UNATTESTED` ceiling, report readiness, or publication authorization.

## 11. Current disposition

- This document is a protocol design only.
- No terminal was initialized and no MT5 history was queried while preparing it.
- No active Runner process or local HCC/history file was accessed.
- No source-completeness or timestamp-basis attestation was created.
- A future execution requires a separate explicit operator approval and a verified isolated research terminal.
