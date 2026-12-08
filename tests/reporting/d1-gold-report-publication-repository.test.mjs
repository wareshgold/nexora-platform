import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { D1GoldReportPublicationRepository } from "../../src/reporting/d1-gold-report-publication-repository.mjs";

const migration = readFileSync(new URL("../../db/migrations/0009_gold_report_publication_atomicity.sql", import.meta.url), "utf8");
const h = (char) => char.repeat(64);

function database() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  const wrap = (sql, values = []) => ({
    run() { const result = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(result.changes) } }; },
    first() { return sqlite.prepare(sql).get(...values) ?? null; },
    all() { return { results: sqlite.prepare(sql).all(...values) }; },
  });
  const d1 = {
    prepare(sql) {
      return { bind(...values) { return wrap(sql, values); } };
    },
    async batch(statements) {
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        const results = statements.map((statement) => {
          // The adapter stores a bound statement as the D1-compatible wrapper.
          const result = statement.run();
          return result;
        });
        sqlite.exec("COMMIT");
        return results;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sqlite, d1 };
}

function fixture() {
  const { sqlite, d1 } = database();
  sqlite.prepare(`INSERT INTO gold_report_revision_records
    (report_id,report_digest,publication_status,review_status,created_at_utc)
    VALUES (?,?,?,?,?)`).run("prior-01",h("a"),"CURRENT_AT_PUBLICATION","UNDER_REVIEW","2026-12-01T00:00:00Z");
  sqlite.prepare(`INSERT INTO gold_report_revision_records
    (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc)
    VALUES (?,?,?,?,?,?,?)`).run("candidate-02",h("b"),"UNPUBLISHED_CANDIDATE","NOT_REVIEWED","prior-01",h("a"),"2026-12-08T00:00:00Z");
  const input = {
    publicationConfirmation: {
      state: "REPORT_PUBLICATION_CONFIRMED_BY_SUPPLIED_DURABLE_EVIDENCE",
      publicationConfirmed: true, maySupersedePriorReport: false,
      candidateId: "candidate-02", candidateContentDigest: h("b"),
      priorReportId: "prior-01", publicationDigest: h("c"),
    },
    receipt: {
      receiptId: "receipt-02", validationDigest: h("d"),
      authorizationId: "auth-02", deliveryId: "delivery-02", attemptId: "attempt-02",
      destinationKey: "PUBLIC_EN", renderedPayloadSha256: h("e"),
      telegramChatId: -1001234567890, telegramMessageId: 88, telegramDate: 1796731200,
      responseBodySha256: h("f"), responseReceivedAtUtc: "2026-12-08T12:00:00Z",
      bindingDigest: h("1"), storageRecordId: "storage-02", storageCommitId: "commit-02",
      storageEvidenceDigest: h("2"), storedAtUtc: "2026-12-08T12:00:01Z",
    },
    priorReport: { reportId: "prior-01", reportDigest: h("a"), publicationStatus: "CURRENT_AT_PUBLICATION", reviewStatus: "UNDER_REVIEW" },
    replacementReport: { reportId: "candidate-02", reportDigest: h("b"), priorReportId: "prior-01", priorReportDigest: h("a"), publicationStatus: "PUBLISHED" },
    eventId: "supersede-02", occurredAtUtc: "2026-12-08T12:01:00Z",
  };
  return { sqlite, d1, input, repo: new D1GoldReportPublicationRepository(d1) };
}

test("migration creates receipt/event ledgers, guarded report projection and append-only triggers", () => {
  const { sqlite } = fixture();
  const names = sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((x) => x.name);
  assert.ok(names.includes("gold_report_publication_receipts"));
  assert.ok(names.includes("gold_report_supersession_events"));
  assert.ok(names.includes("gold_report_revision_records"));
});

test("receipt, supersession event and both status transitions commit atomically", async () => {
  const { sqlite, repo, input } = fixture();
  const result = await repo.commitPublicationAndSupersession(input);
  assert.equal(result.state, "COMMITTED_ATOMICALLY");
  assert.equal(result.sequence, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='candidate-02'").get().publication_status, "CURRENT_AT_PUBLICATION");
});

test("exact replay is idempotent and does not append a second event", async () => {
  const { sqlite, repo, input } = fixture();
  const first = await repo.commitPublicationAndSupersession(input);
  const replay = await repo.commitPublicationAndSupersession(input);
  assert.equal(first.eventDigest, replay.eventDigest);
  assert.equal(replay.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
});

test("event ID reuse for a different receipt is rejected", async () => {
  const { repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  const changed = { ...input, receipt: { ...input.receipt, receiptId: "receipt-other" } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(changed), /event_id_reused_with_different_publication/);
});

test("same event and receipt IDs with altered receipt evidence are not treated as an idempotent replay", async () => {
  const { repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  const tampered = { ...input, receipt: { ...input.receipt, responseBodySha256: h("9") } };
  await assert.rejects(() => repo.commitPublicationAndSupersession(tampered), /event_id_reused_with_different_publication/);
});

test("stale report state or lineage causes full rollback including receipt insert", async () => {
  const { sqlite, repo, input } = fixture();
  sqlite.prepare("UPDATE gold_report_revision_records SET review_status='CLEAR' WHERE report_id='prior-01'").run();
  await assert.rejects(() => repo.commitPublicationAndSupersession(input), /gold_report_revision_lineage_or_state_mismatch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
});

test("competing revisions against one prior report serialize to one winner", async () => {
  const { sqlite, repo, input } = fixture();
  sqlite.prepare(`INSERT INTO gold_report_revision_records
    (report_id,report_digest,publication_status,review_status,prior_report_id,prior_report_digest,created_at_utc)
    VALUES (?,?,?,?,?,?,?)`).run("candidate-03",h("3"),"UNPUBLISHED_CANDIDATE","NOT_REVIEWED","prior-01",h("a"),"2026-12-08T00:02:00Z");
  const competing = {
    ...input,
    publicationConfirmation: {
      ...input.publicationConfirmation, candidateId: "candidate-03",
      candidateContentDigest: h("3"), publicationDigest: h("4"),
    },
    receipt: {
      ...input.receipt, receiptId: "receipt-03", authorizationId: "auth-03",
      deliveryId: "delivery-03", attemptId: "attempt-03",
      telegramMessageId: 89, responseBodySha256: h("5"),
    },
    replacementReport: {
      reportId: "candidate-03", reportDigest: h("3"), priorReportId: "prior-01",
      priorReportDigest: h("a"), publicationStatus: "PUBLISHED",
    },
    eventId: "supersede-03",
  };
  const outcomes = await Promise.allSettled([
    repo.commitPublicationAndSupersession(input),
    repo.commitPublicationAndSupersession(competing),
  ]);
  assert.equal(outcomes.filter((x) => x.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((x) => x.status === "rejected").length, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  const candidates = sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id IN ('candidate-02','candidate-03') ORDER BY report_id").all();
  assert.equal(candidates.filter((x) => x.publication_status === "CURRENT_AT_PUBLICATION").length, 1);
  assert.equal(candidates.filter((x) => x.publication_status === "UNPUBLISHED_CANDIDATE").length, 1);
});

test("crash before transaction leaves no partial state and retry commits normally", async () => {
  const { sqlite, d1, input } = fixture();
  let failBeforeBatch = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      if (failBeforeBatch) {
        failBeforeBatch = false;
        throw new Error("simulated_process_crash_before_batch");
      }
      return d1.batch(statements);
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  await assert.rejects(() => faultRepo.commitPublicationAndSupersession(input), /simulated_process_crash_before_batch/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "COMMITTED_ATOMICALLY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
});

test("crash after receipt insert but before event insert rolls back the entire batch", async () => {
  const { sqlite, d1, input } = fixture();
  let inject = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      if (!inject) return d1.batch(statements);
      inject = false;
      sqlite.exec("BEGIN IMMEDIATE");
      try {
        statements[0].run();
        throw new Error("simulated_process_crash_between_batch_statements");
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  await assert.rejects(() => faultRepo.commitPublicationAndSupersession(input), /simulated_process_crash_between_batch_statements/);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 0);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 0);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "CURRENT_AT_PUBLICATION");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "COMMITTED_ATOMICALLY");
});

test("crash after database commit but before response is recovered as exact idempotent replay", async () => {
  const { sqlite, d1, input } = fixture();
  let loseFirstResponse = true;
  const faultDb = {
    prepare: d1.prepare.bind(d1),
    async batch(statements) {
      const result = await d1.batch(statements);
      if (loseFirstResponse) {
        loseFirstResponse = false;
        throw new Error("simulated_process_crash_after_commit_before_ack");
      }
      return result;
    },
  };
  const faultRepo = new D1GoldReportPublicationRepository(faultDb);
  const recoveredInsideCall = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recoveredInsideCall.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
  assert.equal(sqlite.prepare("SELECT publication_status FROM gold_report_revision_records WHERE report_id='prior-01'").get().publication_status, "SUPERSEDED");
  const recovered = await faultRepo.commitPublicationAndSupersession(input);
  assert.equal(recovered.state, "ALREADY_COMMITTED_IDEMPOTENT_REPLAY");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_publication_receipts").get().n, 1);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM gold_report_supersession_events").get().n, 1);
});

test("unique Telegram identity and append-only receipt/event constraints reject tampering", async () => {
  const { sqlite, repo, input } = fixture();
  await repo.commitPublicationAndSupersession(input);
  assert.throws(() => sqlite.prepare("UPDATE gold_report_publication_receipts SET response_body_sha256=?").run(h("9")), /gold_report_publication_receipts_immutable/);
  assert.throws(() => sqlite.prepare("DELETE FROM gold_report_supersession_events").run(), /gold_report_supersession_events_append_only/);
  assert.throws(() => sqlite.prepare("DELETE FROM gold_report_publication_receipts").run(), /gold_report_publication_receipts_immutable/);
});

test("direct report status mutation cannot bypass supersession event", () => {
  const { sqlite } = fixture();
  assert.throws(
    () => sqlite.prepare("UPDATE gold_report_revision_records SET publication_status='SUPERSEDED' WHERE report_id='prior-01'").run(),
    /gold_report_status_requires_supersession_event/,
  );
});
