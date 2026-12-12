# D1 migrations — ordering rules

Wrangler applies every file under `db/migrations` that matches `*.sql`. The order is
**not** plain alphabetical. Wrangler sorts by the integer prefix of the filename, then
by lexical order for equal numbers (verified in
`@cloudflare/workers-utils` `compareMigrationPaths`, used by `getD1MigrationFiles`).

Consequences:

- `0009_x.sql` and `0009_y.sql` are both accepted. They run in lexical order of the
  full file name, deterministically.
- `0010_...` always runs after every `0009_...`, whatever the tie-break order of the
  `0009` pair.
- Applied names are recorded in `d1_migrations.name`, which is `UNIQUE`. A file is
  applied once, by exact file name.

## Current duplicate prefix

| File | Runs |
|---|---|
| `0009_gold_report_publication_atomicity.sql` | first of the pair |
| `0009_runner_source_record_quarantine_receipts.sql` | second of the pair |

The duplicate exists because two research lines chose the next free number at the same
time:

- gold report publication ledger — commit `2b86d5a`, 2026-12-08
- runner source-record quarantine and receipts — commits `0f95347` and `bf95002`, 2026-12-10

Both migrations are independent. The gold file references only tables it creates itself.
The runner file depends on tables created in `0008_runner_lifecycle_event_evidence.sql`.
`0012_runner_ingest_projection_batch_staging.sql` depends on tables created by
`0009_runner_source_record_quarantine_receipts.sql`.

Ordering is therefore correct today:

```
0008 (runner lifecycle evidence)
0009_gold  (independent)
0009_runner (needs 0008)
0010 → 0012 (0012 needs 0009_runner)
```

## Rules for new migrations

1. Use the next unused number: currently `0013`.
2. Never reuse a number that already has two files.
3. Never rename or edit an applied migration. File names are the applied-migration key.
4. A new migration must not depend on a file with a higher number.
5. `tests/security/d1-schema.test.mjs` guards the file naming and the known `0009` pair.

The duplicate prefix is a naming defect, not an execution defect. Renaming `0009` would
change the migration key for every environment that already applied it, so it must not be
done without an explicit decision and a migration-history plan.
