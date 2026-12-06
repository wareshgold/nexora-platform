import test from "node:test";
import assert from "node:assert/strict";
import worker from "../../src/diagnostics/attempt-ledger-remote-d1-test-worker.mjs";

const token = "local-test-token-only";
const env = {
  ATTEMPT_LEDGER_TEST_MODE: "enabled",
  ATTEMPT_LEDGER_TEST_TOKEN: token,
  DB: {
    prepare(sql) {
      assert.equal(sql, "SELECT 1 AS binding_ok");
      return { async first() { return { binding_ok: 1 }; } };
    },
    batch() { throw new Error("health route must not write"); },
  },
};

function request(path, { method = "GET", authorization = `Bearer ${token}` } = {}) {
  return new Request(`http://127.0.0.1${path}`, {
    method,
    headers: authorization ? { authorization } : {},
  });
}

test("remote D1 test worker is disabled unless its explicit local test flag is enabled", async () => {
  const result = await worker.fetch(
    request("/__test/attempt-ledger/health"),
    { ...env, ATTEMPT_LEDGER_TEST_MODE: "disabled" },
  );
  assert.equal(result.status, 404);
  assert.deepEqual(await result.json(), { error: "test_worker_disabled" });
});

test("remote D1 test worker rejects requests without the exact local test token", async () => {
  const result = await worker.fetch(
    request("/__test/attempt-ledger/health", { authorization: "Bearer wrong" }),
    env,
  );
  assert.equal(result.status, 401);
  assert.deepEqual(await result.json(), { error: "unauthorized" });
});

test("health endpoint proves the configured D1 binding is callable without writing", async () => {
  const result = await worker.fetch(request("/__test/attempt-ledger/health"), env);
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.ready, true);
  assert.equal(body.binding, "DB");
  assert.equal(body.workerExecution, "local");
  assert.equal(body.databaseBinding, "remote");
  assert.equal(typeof body.probeDurationMs, "number");
});

test("health endpoint returns bounded diagnostics when the D1 probe throws", async () => {
  const result = await worker.fetch(
    request("/__test/attempt-ledger/health"),
    {
      ...env,
      DB: {
        prepare() {
          return {
            async first() {
              const error = new Error("remote proxy timed out");
              error.name = "TimeoutError";
              throw error;
            },
          };
        },
        batch() { throw new Error("health route must not write"); },
      },
    },
  );
  assert.equal(result.status, 503);
  const body = await result.json();
  assert.equal(body.error, "remote_d1_binding_probe_failed");
  assert.equal(body.diagnostic.errorName, "TimeoutError");
  assert.equal(body.diagnostic.errorMessage, "remote proxy timed out");
  assert.equal(typeof body.diagnostic.probeDurationMs, "number");
});

test("test worker does not expose an alternate path", async () => {
  const result = await worker.fetch(request("/__test/attempt-ledger/run-now"), env);
  assert.equal(result.status, 404);
  assert.deepEqual(await result.json(), { error: "not_found" });
});

test("test worker refuses non-POST execution requests", async () => {
  const result = await worker.fetch(request("/__test/attempt-ledger/run", { method: "GET" }), env);
  assert.equal(result.status, 405);
  assert.deepEqual(await result.json(), { error: "method_or_path_not_allowed" });
});

test("test worker fails closed when the D1 binding is absent", async () => {
  const result = await worker.fetch(
    request("/__test/attempt-ledger/health"),
    { ...env, DB: undefined },
  );
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { error: "remote_d1_binding_missing" });
});
