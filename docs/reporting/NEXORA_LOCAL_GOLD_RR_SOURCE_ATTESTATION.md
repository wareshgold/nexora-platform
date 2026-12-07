# NEXORA Local Gold RR Source Attestation

**Purpose:** Determine whether the local runner source files match the exact upstream snapshot used for the RR1–RR4 mapping audit.
**Mode:** Read-only. No runner import/execution, MT5 connection, state-file access, or file modification.

## Audited upstream source snapshot

- Wrapper: `scripts/run_sp2l_v3_1_xauusd_forward_test.py`, Git blob `5fe748639aa1ec45acb253dde887c677062a0217`.
- V3.1 config: `scripts/sp2l_v3_1_rr4_act40_config.py`, Git blob `f547df5e83c36a17373e331d1cd55002806a3ce6`.
- Imported runner: `scripts/run_sp2l_author_replica_multi_symbol_forward_test.py`, Git blob `08438ea866be6d8a42caf6dbfef4e4efafb261be`.
- Expected source config values: `TP_R=4.0`, `XAU_PIP_SIZE_PRICE=0.1`.

## Local read-only command

From PowerShell, run this from the NEXORA repository after it is available locally:

```powershell
python .\scripts\reporting\attest_gold_rr_source_snapshot.py --runner-root 'F:\Mirzaei\Private\1\xauusd-strategy-a-v3-1-trailing-retry-20261103'
```

The script prints one compact JSON record. It computes Git blob SHA-1 and SHA-256 for only the three listed source files and reads the two expected numeric config assignments. It does not execute or import those files.

## Interpretation

- `ATTESTED_AUDITED_SNAPSHOT`: all three local source blobs and both config values match this audited snapshot.
- `NOT_ATTESTED`: at least one file is missing/modified or a config value differs. This is not automatically a fault; it means the historical source audit cannot be applied to the active local source without a fresh audit.
- `ROOT_NOT_FOUND`: supplied local runner root does not exist.

Do not edit, replace, reset, or downgrade the local runner to make the hashes match. A mismatch is evidence for a new source audit, not a reason to overwrite local files. No live MT5 account, terminal, runner state, or execution setting is changed by this diagnostic.
