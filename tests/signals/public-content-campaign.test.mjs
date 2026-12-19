import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFile } from "node:fs/promises";
import {
  PUBLIC_CONTENT_CAMPAIGN,
  runScheduledPublicContent,
} from "../../src/signals/public-content-campaign.mjs";

const migrations = await Promise.all([
  "../../db/migrations/0016_public_content_posts.sql",
].map((path) => readFile(new URL(path, import.meta.url), "utf8")));

function makeDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const migration of migrations) sqlite.exec(migration);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = {
        bind(...args) { values = args; return statement; },
        run() { const r = sqlite.prepare(sql).run(...values); return { meta: { changes: Number(r.changes) } }; },
        first() { return sqlite.prepare(sql).get(...values) ?? null; },
        all() { return { results: sqlite.prepare(sql).all(...values) }; },
      };
      return statement;
    },
  };
  return { sqlite, db };
}

const ENV = {
  TELEGRAM_BOT_TOKEN: "123456789:synthetic_test_token_value",
  TELEGRAM_PUBLIC_FA_CHAT_ID: "-1001",
  TELEGRAM_PUBLIC_EN_CHAT_ID: "-1002",
};

test("campaign posts today's item once to both public channels with the VIP link", async () => {
  const { sqlite, db } = makeDb();
  try {
    // 2026-12-19T08:45Z is Tehran 2026-12-19 12:15.
    const calls = [];
    const fetchImpl = async (url, init) => {
      calls.push({ method: String(url).split("/").pop(), body: JSON.parse(init.body) });
      return new Response(JSON.stringify({ ok: true, result: { message_id: 700 + calls.length } }), { status: 200 });
    };
    const first = await runScheduledPublicContent({ DB: db, ...ENV },
      { now: new Date("2026-12-19T08:45:00Z"), fetchImpl });
    assert.equal(first.status, "DONE");
    assert.equal(first.posted.length, 2);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].body.chat_id, "-1001");
    assert.match(calls[0].body.text, /https:\/\/t\.me\/\+f31O2yA4R8AxMzBk/);
    assert.match(calls[1].body.text, /https:\/\/t\.me\/\+qABbLxNDqUsyZDE0/);
    assert.match(calls[1].body.text, /Join VIP/);

    const second = await runScheduledPublicContent({ DB: db, ...ENV },
      { now: new Date("2026-12-19T08:50:00Z"), fetchImpl });
    assert.equal(second.status, "DONE");
    assert.equal(second.posted.length, 0);
    assert.equal(calls.length, 2);
    const rows = sqlite.prepare("SELECT COUNT(*) AS total FROM public_content_posts").get();
    assert.equal(rows.total, 2);
  } finally { sqlite.close(); }
});

test("campaign is idle outside its scheduled Tehran hour and all items carry a VIP link", async () => {
  const { sqlite, db } = makeDb();
  try {
    const idle = await runScheduledPublicContent({ DB: db, ...ENV },
      { now: new Date("2026-12-19T06:00:00Z") });
    assert.equal(idle.status, "NOT_DUE");
    for (const item of PUBLIC_CONTENT_CAMPAIGN) {
      assert.match(item.fa, /t\.me\/\+/);
      assert.match(item.en, /t\.me\/\+/);
    }
    assert.equal(PUBLIC_CONTENT_CAMPAIGN.length, 6);
  } finally { sqlite.close(); }
});
