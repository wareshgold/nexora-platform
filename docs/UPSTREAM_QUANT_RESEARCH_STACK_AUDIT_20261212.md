# Open-Source Quant Research Stack Audit

**Project:** NEXORA / SP2L research infrastructure  
**Audit date:** 2026-12-12  
**Status:** RESEARCH ONLY — NO DIRECT ADOPTION APPROVED  
**NEXORA base:** `develop` @ `915ad676edb869891e0a141570fa5c86ec8eae8a3ba9d7daad6c157531ed5165`  
**Audit branch:** `research/upstream-quant-stack-audit-20261212`

## 1. Executive decision

The three reviewed projects are not interchangeable and none is approved as a replacement for the current NEXORA publication infrastructure, the SP2L Runner, or the Strategy A research engine.

| Project | Best-fit role | Decision |
|---|---|---|
| NautilusTrader | Event-driven architecture, state lifecycle, reconciliation and recovery design reference | **Reference only**; do not migrate the Runner |
| PyEventBT | MT5 simulator/mock concepts and negative-test inspiration | **Do not adopt as a trusted simulator**; alpha maturity and insufficient execution-test evidence |
| VectorBT Community | Fast exploratory/vectorized research and broad hypothesis screening | **Conditional research candidate only**; Commons Clause commercial restriction and no Community limit-order feature claim |
| Optuna (additional candidate) | Controlled experiment orchestration after rules are frozen | **Candidate for isolated Factory evaluation** |
| QuantStats (additional candidate) | Read-only performance reporting from a validated trade ledger | **Candidate for isolated reporting evaluation** |

**No source from these projects was copied into NEXORA. No package was installed. No test suite or benchmark was executed.** This is a source-and-metadata audit, not a reproducible runtime qualification, security audit, legal opinion, or proof of trading edge.

## 2. Non-negotiable boundaries

This audit does not authorize:
- Changes to the active SP2L Runner, MT5 account, broker settings, execution behavior, or live/demo processes.
- Changes to canonical Strategy A rules, entry/exit logic, P-Gap, AB=CD geometry, fill semantics, or order-management rules.
- Importing external trading signals, indicators, strategies, SL/TP rules, position sizing rules, or optimization outputs as canonical SP2L logic.
- Production BUY/SELL decisions or autonomous strategy definition by AI.
- Automatic publication of signals to public or VIP Telegram channels.
- Deployment, migration, dependency installation, merge, or production cutover.

Source meaning remains authoritative. Any unresolved SP2L geometry stays unresolved. Statistical results cannot promote an unconfirmed rule into canonical status.

## 3. Source revisions and evidence scope

The following upstream revisions were inspected:

| Project | Branch | Reviewed commit | Source date |
|---|---|---|---|
| `nautechsystems/nautilus_trader` | `develop` | `5d31bdafdc6bb55b317466a3d914403d4e9c4b6f` | 2026-12-12 |
| `marticastany/pyeventbt` | `develop` | `157d9fe0885824318b54abef3431c878568e1973` | 2026-10-14 |
| `polakowo/vectorbt` | `master` | `16eae937db92ce990db544af5ac9434b1b1f4226` | 2026-11-28 |

Reviewed source areas included repository metadata and declared licenses, README and architecture documentation, selected manifests, test-directory inventories, PyEventBT execution/simulator source paths, VectorBT portfolio/test structure, and NautilusTrader live/event-sourcing documentation.

This scope does not establish the absence of defects in unreviewed files. Branch heads can move; any later adoption review must pin and re-check the exact source commit and all transitive dependencies.

## 4. NautilusTrader

**Repository:** https://github.com/nautechsystems/nautilus_trader  
**License declared by repository:** LGPL-3.0; Python package metadata declares LGPL-3.0-only.  
**Reviewed branch state:** Rust-native v2 development line; package metadata identifies version 2.0.0rc8 and Python >=3.13,<3.15. The README distinguishes stable v1 from v2 release-candidate/development wheels.

### 4.1 Relevant engineering patterns

The repository has a substantial Rust workspace split into dedicated crates for core, model, data, execution, backtest, live, persistence, event store, adapters, portfolio, risk, and testkit. Python bindings are maintained separately under `python/`, with unit, integration, acceptance, persistence, and memory-leak test groupings.

Its documented architecture uses domain-driven design, event-driven processing, publish/subscribe and request/response messaging, ports-and-adapters, and crash-only design. The live lifecycle describes cache restoration, data/execution client connection, optional startup reconciliation, event-loop operation, and coordinated shutdown.

These are valuable design references for:
- Separating broker/venue adapters from internal domain events.
- Explicit order and position state transitions.
- Startup and runtime reconciliation.
- Handling unknown command outcomes after transport failures.
- Testing lifecycle, persistence, and recovery separately.
- Keeping strategy logic independent of infrastructure.

### 4.2 Important limitation: event store is not automatically a transactional outbox

NautilusTrader's event-sourcing documentation describes a durable event history and replay/reconstruction model. However, its live-trading documentation also states that event-store capture does not gate event dispatch on durable commit; persistence may be asynchronous, and a persistence failure does not roll back an in-memory insertion or prevent publication.

Therefore, its event-store design must **not** be treated as proof of atomic database-commit-before-publication semantics. It is a useful reference for event history, replay, and state reconstruction, but it does not replace NEXORA's own transactional outbox, attempt ledger, Telegram response evidence, and idempotency contracts.

This distinction is material. NEXORA delivery must continue to rely on its own verified transaction and delivery contracts, not an assumed property of an external event store.

### 4.3 Adoption and compatibility risks

- The project is a large Rust/Python system, not a small library to embed into the current Python MT5 Runner.
- Current v2 package metadata requires Python 3.13–3.14 and identifies v2 as a release-candidate line; the README explicitly warns against using release candidates for production systems controlling real capital.
- LGPL-3.0 obligations require a component/linking/distribution review before commercial redistribution or modification.
- A native MT5 adapter compatible with the current Runner's broker and account contracts was not established by this review.
- Replacing the current Runner would introduce a substantial migration, testing, and operational burden.

**Decision:** retain as an architecture reference. Do not migrate the Runner or make it a NEXORA runtime dependency.

## 5. PyEventBT

**Repository:** https://github.com/marticastany/pyeventbt  
**License:** Apache-2.0  
**Reviewed branch:** `develop`, commit `157d9fe0885824318b54abef3431c878568e1973`  
**Package metadata:** version 0.0.14; Python ^3.12; development status classifier is Alpha.

### 5.1 Relevant structure

The repository separates signal, sizing, risk, execution, broker, portfolio, backtest, event, and data-provider modules. It contains separate MT5 live and simulator execution connectors, plus an MT5 simulator wrapper. Its README documents an event chain from market bar through strategy, signal, sizing, risk, order, execution, fill, and portfolio.

This makes the code useful to inspect for:
- Mock API boundary design.
- Event object contracts.
- Separating simulator and live connectors.
- Risk/sizing interfaces.
- Negative test scenarios around broker responses.

### 5.2 Maturity and test evidence

The current `tests/` directory contains one test module, for the FXMacroData calendar connector. The test uses fake HTTP responses and a local HTTP server to test API-key headers, malformed payloads, and redirect blocking. It does not establish execution-engine, order-fill, pending-order, MT5 mock, or backtest/live parity coverage.

The changelog is particularly informative because it records real simulator/live mismatches and fixes, including:
- A stop-loss modification simulator check that differed from MT5 behavior.
- A multi-symbol equity calculation defect.
- A race in the live MT5 data provider that could skip/duplicate a bar.
- Handling of `None` from MT5 order-send operations.
- Numeric conversion requirements for live SL/TP modification requests.

These fixes are positive evidence of active bug discovery, but they also demonstrate why the simulator cannot be assumed to reproduce broker behavior without independent fixtures and reconciliation tests.

### 5.3 Specific gaps for SP2L

No reviewed evidence demonstrates parity with the current XAUUSD broker's:
- Bid/ask and spread behavior.
- Pending Limit order eligibility and fill rules.
- Partial fills, rejection codes, and broker-specific stop-distance rules.
- Tick-level sequencing and intrabar SL/TP precedence.
- Order/position identity and restart recovery.
- Contract size, tick value, volume step, and commission/swap accounting.

The package's Alpha classification and thin execution-specific test evidence are insufficient for a trusted Strategy A backtest or execution simulator.

**Decision:** do not adopt as the SP2L simulator. Study selected interfaces and changelog failure cases only. Any borrowed concept must first be implemented as an independent synthetic fixture against NEXORA/SP2L contracts.

## 6. VectorBT Community

**Repository:** https://github.com/polakowo/vectorbt  
**Reviewed branch:** `master`, commit `16eae937db92ce990db544af5ac9434b1b1f4226`  
**License:** Apache-2.0 with Commons Clause.

### 6.1 Research strengths

VectorBT is a vectorized Python research toolkit built around pandas/NumPy/Numba, with an optional Rust engine. Its public repository includes portfolio analysis, signal tooling, parameter broadcasting, interactive visualization, and a broad test suite covering portfolio, engine, signals, indicators, returns, records, data, and plotting.

Potential uses in an isolated Factory research adapter:
- Fast exploratory analysis of already-defined candidate events.
- Parameter-sensitivity visualization.
- Broad screening of signal/feature combinations.
- Portfolio-level descriptive analytics where assumptions are explicitly controlled.

### 6.2 Commercial license restriction

The repository's actual `LICENSE.md` identifies the license as Apache 2.0 with Commons Clause. The Commons Clause excludes the right to sell the software in the defined sense, including providing a fee-based product or service whose value derives substantially from the software.

The VectorBT README also describes the Community edition as distinct from VectorBT PRO and lists limit orders, leverage, and several other capabilities as PRO extensions. These capabilities must not be attributed to the Community edition.

This is a material commercial restriction for a subscription or hosted NEXORA service. No legal conclusion is made here, but the current license is a **no-go for incorporation into a paid NEXORA product unless the licensor grants a suitable written exception or counsel confirms a permitted use case**.

### 6.3 Simulation limitations

VectorBT's vectorized simulation can be useful for screening but is not, by itself, evidence of broker-accurate execution. The public README directs users to PRO for limit-order simulation. The current audit did not validate XAUUSD tick-level fills, intrabar ordering, pending-order lifecycle, broker stops levels, or MT5 reconciliation.

Even if license constraints were resolved, VectorBT must not be the source of truth for SP2L fills or execution outcomes.

**Decision:** do not install or integrate now. Consider only an isolated research prototype after legal clearance and a data/semantics compatibility test. If legal clearance is unavailable, prefer permissively licensed alternatives.

## 7. Additional candidates: Optuna and QuantStats

These were not part of the three-project source audit; they are preliminary candidates based on official repository metadata and documentation.

### 7.1 Optuna

- Repository: https://github.com/optuna/optuna
- Declared license: MIT.
- Purpose: hyperparameter/experiment optimization with a define-by-run search-space API.

Potential Factory role: orchestrate controlled experiments after the source-defined geometry and admissible parameter ranges are frozen. It must not invent missing Strategy A geometry or optimize across unresolved definitions.

Required safeguards:
- Keep development, validation, and fresh holdout partitions separate.
- Log every trial, search-space definition, objective, data hash, code hash, and random seed.
- Account for multiple testing and selection bias.
- Do not select a candidate based solely on in-sample Sharpe, net profit, or a single best trial.
- Never permit Optuna output to update canonical/live configuration automatically.

### 7.2 QuantStats

- Repository: https://github.com/ranaroussi/quantstats
- Declared license: Apache-2.0.
- Purpose: portfolio analytics, return/risk statistics, drawdown analysis, plots, and reports.

Potential Factory role: read-only reporting over an independently validated return series or trade ledger. Its output must be reconciled to the canonical trade records and the definitions used by the Factory.

Required safeguards:
- Document return sampling frequency and annualization assumptions.
- Define treatment of open trades, deposits/withdrawals, costs, missing periods, and flat periods.
- Cross-check core metrics against independently implemented calculations and synthetic fixtures.
- Do not use a performance report as proof of a statistical edge by itself.

## 8. Comparative decision matrix

| Requirement | NautilusTrader | PyEventBT | VectorBT Community |
|---|---|---|---|
| Event-driven runtime | Strong | Yes, Python | Not its primary model |
| MT5-specific integration | Not established here | Native MT5 paths | No native MT5 execution layer established |
| State recovery/reconciliation design | Strong reference | Insufficient evidence | Not an execution focus |
| Simulator/live parity evidence | Extensive design documentation, still explicit differences | Changelog documents mismatches; limited execution tests | Not a broker-parity guarantee |
| Parameter-scale research | Possible, but heavyweight | Not primary strength | Strong |
| Execution/fill truth for current broker | Must be independently validated | Not established | Not established |
| Commercial license fit | LGPL review required | Apache-2.0 | Commons Clause is a major blocker |
| Recommendation | Reference architecture | Study only | Conditional research only |

## 9. Recommended NEXORA/SP2L architecture

Keep existing system boundaries and use external projects only behind isolated, replaceable research adapters.

1. **Canonical evidence and geometry:** source-confirmed SP2L rules and frozen definitions remain authoritative. No external library defines them.
2. **Existing Runner and MT5 evidence:** preserve current execution, broker reconciliation, and immutable evidence pipeline.
3. **Research data adapter:** export deterministic, versioned datasets from approved local MT5 data and validated trade/event records. Include source hashes and explicit timezone, symbol, price-side, and sampling semantics.
4. **Synthetic fixture layer:** test data availability, event ordering, gaps, duplicate events, partial fills, ambiguous fills, costs, and restart boundaries. Fixtures test documented contracts; they do not invent canonical rules.
5. **Research engines:** use a deterministic in-house event/fill harness as the execution reference. Evaluate VectorBT only for exploratory screening if licensing permits.
6. **Experiment orchestration:** evaluate Optuna only after the search space and objective are approved and frozen.
7. **Statistics/reporting:** evaluate QuantStats as a read-only report renderer, with independent metric cross-checks.
8. **Validation sequence:** Development → untouched validation → robustness/stability → fresh holdout. No holdout reuse for tuning.
9. **Production gate:** human approval, evidence review, explicit release, and operational controls. AI can assist research and analysis but cannot make autonomous production BUY/SELL decisions.

## 10. Next validation tasks

No installation or integration is authorized by this audit. The next low-risk steps, each on a separate isolated research branch/environment, are:

1. Build a feature-by-feature comparison of the current Factory's data contract against VectorBT's required inputs. Do not feed unresolved fill assumptions into it.
2. Create synthetic fixtures for the PyEventBT failure classes found in its changelog, using NEXORA's own explicit broker/execution contracts.
3. Extract a small set of NautilusTrader lifecycle patterns into design notes: order state transitions, unknown command outcomes, startup reconciliation, shutdown recovery, and replay boundaries.
4. Evaluate Optuna and QuantStats independently with fixed synthetic datasets and reproducible seeds.
5. Produce a license decision before any package installation or commercial use.
6. Only after those checks, propose a narrow adapter proof-of-concept with a documented rollback and no Runner or production changes.

## 11. Audit limitations and approval

This review did not:
- Install packages or resolve dependency trees.
- Run upstream unit/integration tests.
- Execute performance benchmarks.
- Validate broker fills or MT5 behavior.
- Perform static vulnerability scanning or SBOM generation.
- Provide legal advice or obtain licensor permission.
- Inspect every source file or every dependency.

**Final status: RESEARCH ONLY. No direct adoption approved.** The most immediately useful output is the architecture and test-design knowledge from NautilusTrader, the negative-test ideas from PyEventBT, and the research/reporting role separation suggested by VectorBT, Optuna, and QuantStats. No external project is evidence of a profitable SP2L edge.
