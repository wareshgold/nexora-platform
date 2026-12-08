# Gold signal evidence snapshot service

`loadGoldSignalEvidenceSnapshot(repository, lookup)` is the application service joining the existing read-only D1 signal query to the evidence-only snapshot builder.

- It requires the existing repository's `listBySignal` method.
- It passes the exact server namespace, privacy-safe account fingerprint, and signal ID to that repository.
- It does not broaden the lookup, create an alternate correlation algorithm, or infer missing links.
- It returns the immutable evidence snapshot defined in [NEXORA_GOLD_SIGNAL_EVIDENCE_SNAPSHOT_CONTRACT.md](NEXORA_GOLD_SIGNAL_EVIDENCE_SNAPSHOT_CONTRACT.md).

The service is not exposed as a new Worker route and does not change the existing Admin query route. It does not access MT5, D1 directly, Telegram, or production configuration.
