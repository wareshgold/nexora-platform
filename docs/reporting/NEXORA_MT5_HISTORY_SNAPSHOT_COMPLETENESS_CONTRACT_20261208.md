# NEXORA MT5 History Snapshot Completeness Contract

Date: 2026-12-08  
Status: RESEARCH CONTRACT — NOT A SOURCE ATTESTATION, COLLECTION AUTHORIZATION, OR PUBLICATION APPROVAL  
Base: `feature/gold-account-report-view-model-20261208`

## 1. Purpose

Define what must be proven before a set of MT5 history-deal exports may be described as a complete account-history snapshot for XAUUSD performance reporting.

This contract closes a specific evidence gap: a successful `history_deals_get` call and a non-empty response prove that the API returned rows, not that every eligible deal in the intended reporting scope was returned.

The contract does not authorize a terminal connection, a new collection, Runner access, changes to MT5 files, database writes, Worker deployment, Telegram delivery, or publication.

## 2. Current collector facts

The current read-only collector:

- accepts bounded time-interval queries of at most eight days;
- preserves requested epoch bounds and labels the request timezone as UTC;
- preserves broker-returned `time` and `time_msc` without converting them;
- marks returned timestamp basis as `UNVERIFIED_PRESERVE_RAW`;
- marks time-interval query completeness as `UNVERIFIED_SOURCE_QUERY_LIMITS`;
- treats API `None` as `SOURCE_ERROR`, not an empty result;
- can query an exact `position_id` separately;
- does not establish that the API has no undocumented row cap, truncation, or server-side omission behavior.

A successful response, an empty response, a returned row count, or a successful per-position query must not be promoted into a complete account-period snapshot without additional evidence.

## 3. Snapshot identity

Every candidate snapshot must have an immutable manifest containing:

- unique snapshot ID;
- exact account/server namespace and privacy-safe account fingerprint;
- exact broker symbol name;
- terminal executable identity and build;
- MetaTrader5 Python package version;
- collector source commit and SHA-256;
- query-plan version;
- snapshot creation time in UTC;
- exact intended reporting scope and period;
- raw export file names, byte lengths, SHA-256 digests, and row counts;
- all query attempts, including failed, empty, retried, overlapping, and quarantined results;
- reconciliation output identity and digest, if reconciliation has been performed.

The raw account login, passwords, API keys, bot tokens, and other credentials must not appear in the manifest or ordinary logs.

A digest identifies bytes; it does not prove that the bytes contain all source records.

## 4. Query coverage requirements

For time-interval collection, the manifest must preserve each exact request as submitted:

- requested start and end values;
- request timezone/offset representation;
- interval boundary convention as established by the actual API contract;
- exact symbol and account namespace;
- response status and source row count;
- collector-filtered row count;
- quarantined row count and reasons;
- source error details where available;
- retrieval timestamp and terminal/package identity.

The query plan must demonstrate that the union of requested intervals covers the entire intended period with no unrequested gaps. Any overlap must be intentional, recorded, and reconciled by stable namespaced deal identity. Do not silently sort, discard, or overwrite conflicting records.

A gap-free query plan is necessary but not sufficient: it does not prove that the source returned every row inside each requested interval.

## 5. Source completeness evidence

Before source completeness can be attested, the evidence package must answer all of the following:

1. What authoritative API/terminal behavior establishes that the selected query method returns all matching deals for each requested interval?
2. Is there a documented or empirically established maximum response size, pagination rule, or truncation behavior for the installed terminal/API version?
3. How is truncation detected? If it cannot be detected or ruled out, completeness remains unverified.
4. Are corrections, late-arriving deals, broker adjustments, and history refreshes possible after collection? What observation/re-collection policy covers them?
5. How is the full population of candidate XAUUSD positions discovered independently of already-known Runner events or a preselected list of position IDs?
6. How are account/server identity, symbol scope, and the intended period tied to the source export?
7. How are duplicate and conflicting deal tickets handled across overlapping queries and repeated snapshots?

A per-position query can help reconcile a known position. It cannot by itself establish that the discovery set contains every eligible position in the reporting period.

If any question lacks authoritative or independently corroborated evidence, the source completeness state remains unverified. Do not fill the gap with a guessed page size, assumed API behavior, or a boolean supplied by the collector.

## 6. Timestamp basis is a separate gate

Query request timezone and returned deal timestamp basis are different facts.

- Preserve raw `time` and `time_msc` values unchanged.
- Do not infer that returned deal timestamps are UTC because the request bounds were constructed as UTC-aware datetimes.
- Do not convert deal timestamps to Tehran reporting dates until the returned timestamp basis and server offset behavior have been independently verified against known terminal observations.
- Record the verification method, reference observations, terminal/server identity, and reviewer.
- If the timestamp basis is unresolved, period membership and daily/weekly reports remain blocked even if row completeness is otherwise established.

Completeness and timestamp-basis attestations must remain separate.

## 7. Required snapshot states

Use only these evidence states:

| State | Meaning | May set `historySnapshotComplete`? |
|---|---|---:|
| `BLOCKED_SOURCE_ERROR` | One or more required source queries failed or returned an invalid result | No |
| `BLOCKED_COVERAGE_GAP` | Intended period is not fully covered by the recorded query plan | No |
| `BLOCKED_QUARANTINE_OR_CONFLICT` | Rows are quarantined or duplicate identities have conflicting payloads | No |
| `STRUCTURALLY_COVERED_UNATTESTED` | Query plan and manifest are structurally consistent, but source completeness is not independently established | No |
| `SOURCE_COMPLETENESS_ATTESTED` | Independent evidence supports complete source retrieval for the exact snapshot scope and source version | Only with the exact attestation record |
| `SUPERSEDED` | A later source refresh or correction invalidates this snapshot as the current reporting basis | No |

A collector must never emit `SOURCE_COMPLETENESS_ATTESTED` merely because its own API call succeeded or its local checks passed.

## 8. Attestation record

A source-completeness attestation must be a separate, immutable record bound to:

- snapshot ID and manifest digest;
- exact account/server namespace, symbol, and reporting scope;
- terminal build, package version, and collector source hash;
- evidence references supporting API completeness and truncation handling;
- query coverage review result;
- duplicate/conflict/quarantine review result;
- late-history/correction policy and its application status;
- reviewer identity and review timestamp;
- explicit limitations and unresolved items.

Changing the snapshot bytes, query plan, source identity, or scope invalidates the attestation and requires a new review. The attestation record must not be synthesized by the report builder or inferred from a collector status field.

## 9. Report-readiness mapping

The report view-model's `historySnapshotComplete` input may be true only when:

1. the immutable manifest matches the exact raw exports used downstream;
2. the query plan covers the intended scope without gaps;
3. no source errors, unresolved quarantines, or conflicting duplicate payloads remain;
4. source-side truncation/limit behavior is ruled out or otherwise accounted for by evidence;
5. the full candidate population is independently established;
6. a separate source-completeness attestation references this exact snapshot ID and digest.

The separate `historyTimeBasisVerified` input remains false until the timestamp-basis review in Section 6 is complete.

The report builder must continue to reject missing/false attestations. No report code in this contract creates or upgrades them.

## 10. Synthetic acceptance cases

Before implementing a validator, tests must cover at least:

1. contiguous intervals covering the exact period;
2. a one-second gap at a boundary; fractional epoch-second query bounds are rejected rather than rounded. The current collector contract uses integer epoch seconds, so sub-second query-boundary coverage is not claimed;
3. overlapping intervals with identical duplicate rows;
4. overlapping intervals with conflicting payloads for one namespaced deal key;
5. a failed query among otherwise successful queries;
6. a valid empty interval;
7. a response marked potentially truncated;
8. unknown source row limit behavior;
9. a per-position query set with incomplete position discovery;
10. a late-arriving deal that supersedes a prior snapshot;
11. changed raw export bytes with stale manifest digest;
12. a valid structural manifest with no independent source attestation;
13. source completeness attested but timestamp basis still unverified;
14. timestamp basis verified but source completeness still unverified;
15. account/server/symbol mismatch between query slices.

All tests must use synthetic fixtures. They must not connect to MT5 or access local terminal files.

## 11. Explicit non-goals and safety

This contract does not:

- define MT5 undocumented response limits or pagination behavior;
- assert that the current collector has complete source coverage;
- establish a timestamp conversion or broker-server offset;
- infer missing positions from Runner events;
- change position reconciliation, gross/net P&L, or trade-outcome semantics;
- read, copy, hash, rename, or modify locked MT5 history files;
- access the running Runner or change its configuration;
- connect to D1, Worker, Outbox, or Telegram;
- authorize customer reporting or publication.

## 12. Exit criteria for the next implementation step

The pure structural validator is implemented in `src/reporting/mt5-history-snapshot-structure-validator.mjs`, with synthetic tests in `tests/reporting/mt5-history-snapshot-structure-validator.test.mjs`. It validates UTF-8 export byte length and SHA-256, JSON row counts, exact account/server/symbol binding, integer epoch-second query bounds, query-to-export one-to-one mapping, half-open interval coverage, in-slice row timestamps, and duplicate/conflicting namespaced deal tickets. It returns `STRUCTURALLY_COVERED_UNATTESTED` at best. It always returns `historySnapshotComplete: false` and cannot mint source or timestamp attestations. Query bounds are integer epoch seconds; the validator does not claim sub-second query-boundary coverage.

Local collection remains a separate operator-authorized step after runtime attestation and a safe collection plan. No action against the active MT5 terminal or Runner is implied by this contract.


## 13. Structural validator input contract

The validator accepts a JSON-compatible object:

- `manifest.snapshotId`: non-empty immutable snapshot identifier;
- `manifest.account.serverNamespace` and `accountFingerprint`;
- `manifest.scope.symbol`, `fromEpochUtc`, and exclusive `toEpochUtc`;
- `exports[]`: unique `name`, exact UTF-8 `content`, `byteLength`, SHA-256 hex digest, and parsed `rowCount`;
- `queries[]`: one `TIME_INTERVAL` query per export, exact account/server/symbol identity, integer epoch-second bounds, status, XAUUSD row count, raw API-returned row count, quarantine count, and export name.

Each export must be referenced exactly once by one query. Each deal row must include a positive integer `ticket`, exact scoped symbol, and integer epoch-second `time` within that query's half-open interval. Identical duplicate ticket payloads across intentional overlaps are counted once; conflicting payloads are blocked.

This is a structural input contract. The reviewed collector adapter is responsible for mapping the current collector envelope into this shape. The validator does not infer a manifest from collector output, perform source collection, or consume a boolean attestation as proof.


## 14. Current collector envelope adapter

`src/reporting/mt5-history-collector-snapshot-adapter.mjs` maps immutable JSON exports from the current read-only collector into the structural validator input. It requires the collector's interval query kind, UTC request label, explicitly unverified raw timestamp basis, exact account/server fingerprint and symbol match, XAUUSD row count, raw API-returned row count, and quarantine list. `apiReturnedRowCount` preserves the number of records returned by `history_deals_get` before exact-symbol filtering; `sourceRowCount` remains the number of exact-symbol rows in `rows`.

The collector now preserves `apiReturnedRowCount` separately from `sourceRowCount`, so downstream evidence can distinguish the API's raw response population from the exact XAUUSD rows retained after symbol filtering. The adapter requires this raw count to be a safe integer no smaller than the retained row count. This is an audit field only: it is not an independent completeness check and does not attest that the API returned every eligible deal.\n\nThe adapter verifies the manifest's byte length and SHA-256 against the exact UTF-8 collector export before parsing it. It deliberately ignores the collector's `complete` boolean and `completeness` label as attestation evidence. A collector `SOURCE_ERROR`, mismatched identity, unexpected timestamp-basis label, or quarantined row blocks the snapshot.

The adapter does not create or alter the collector output, connect to MT5, persist evidence, or attest API result completeness. The raw collector output remains immutable input. This adapter is tested only with synthetic collector envelopes.

## 15. Repeated snapshot comparison

`src/reporting/mt5-history-snapshot-repeatability.mjs` compares two independently captured immutable Collector snapshots. Both snapshots must pass the adapter's structural checks, share the exact account/server and reporting scope, have distinct IDs, and carry strictly chronological UTC capture timestamps. The comparator reports observed additions, removals, payload changes, or an unchanged observed population. It binds both manifests and sorted export digests in deterministic SHA-256 comparison digests and reports counts rather than raw deal tickets.

The comparison is not causal attribution. New identities may be late history, population changes, or retrieval variance; removals and changed payloads may be source revisions, broker corrections, or query variance. Even identical repeated retrievals cannot rule out consistent omission by the API. Every result keeps `historySnapshotComplete=false` and `timestampBasisVerified=false`. Synthetic tests only; no live collection is authorized.
