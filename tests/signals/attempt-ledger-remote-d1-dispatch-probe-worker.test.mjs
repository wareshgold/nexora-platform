import assert from "node:assert/strict";
import test from "node:test";

import worker from "../../src/diagnostics/attempt-ledger-remote-d1-dispatch-probe-worker.mjs";

test("dispatch probe emits fetch boundary markers without logging bearer credentials", async () => {
  const captured = [];
  const originalLog = console.log;
  const secret = "local-probe-secret-must-not-appear";

  console.log = (...values) => captured.push(values.join(" "));
  try {
    const request = new Request("http://127.0.0.1/__test/attempt-ledger/health", {
      method: "GET",
      headers: { authorization: `Bearer ${secret}` },
    });
    const env = {
      ATTEMPT_LEDGER_TEST_MODE: "enabled",
      ATTEMPT_LEDGER_TEST_TOKEN: secret,
      DB: {
        batch() {},
        prepare(sql) {
          assert.equal(sql, "SELECT 1 AS binding_ok");
          return { first: async () => ({ binding_ok: 1 }) };
        },
      },
    };

    const response = await worker.fetch(request, env);
    const body = await response.json();

    assert.equal(response.status, 200);
    assert.equal(body.ready, true);
    assert.equal(body.databaseBinding, "remote");
    assert.match(captured.join("\n"), /worker_fetch_enter/);
    assert.match(captured.join("\n"), /worker_fetch_return/);
    assert.doesNotMatch(captured.join("\n"), new RegExp(secret));
    assert.match(captured.join("\n"), /"status":200/);
  } finally {
    console.log = originalLog;
  }
});

test("dispatch probe records a bounded health failure while preserving the 503 response", async () => {
  const captured = [];
  const originalLog = console.log;

  console.log = (...values) => captured.push(values.join(" "));
  try {
    const request = new Request("http://127.0.0.1/__test/attempt-ledger/health", {
      method: "GET",
      headers: { authorization: "Bearer test-only-token" },
    });
    const env = {
      ATTEMPT_LEDGER_TEST_MODE: "enabled",
      ATTEMPT_LEDGER_TEST_TOKEN: "test-only-token",
      DB: {
        batch() {},
        prepare() {
          return { first: async () => { throw new Error("synthetic read-only failure"); } };
        },
      },
    };

    const response = await worker.fetch(request, env);
    const body = await response.json();
    const logText = captured.join("\n");

    assert.equal(response.status, 503);
    assert.equal(body.error, "remote_d1_binding_probe_failed");
    assert.equal(body.diagnostic.errorMessage, "synthetic read-only failure");
    assert.match(logText, /worker_fetch_enter/);
    assert.match(logText, /worker_fetch_return/);
    assert.match(logText, /synthetic read-only failure/);
    assert.doesNotMatch(logText, /test-only-token/);
  } finally {
    console.log = originalLog;
  }
});
