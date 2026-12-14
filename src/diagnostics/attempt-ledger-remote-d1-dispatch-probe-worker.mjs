import worker from "./attempt-ledger-remote-d1-test-worker.mjs";

const MARKER = "[NEXORA_REMOTE_D1_DISPATCH_PROBE]";
const HEALTH_PATH = "/__test/attempt-ledger/health";

function emit(stage, fields = {}) {
  // Never log request headers, bearer credentials, or environment values.
  console.log(`${MARKER} ${JSON.stringify({ stage, ...fields })}`);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const startedAt = Date.now();

    emit("worker_fetch_enter", {
      method: request.method,
      pathname: url.pathname,
      dbBindingPresent: Boolean(env.DB),
      dbPrepareAvailable: typeof env.DB?.prepare === "function",
      testModeEnabled: env.ATTEMPT_LEDGER_TEST_MODE === "enabled",
      isHealthRequest: url.pathname === HEALTH_PATH,
    });

    try {
      const result = await worker.fetch(request, env, ctx);
      if (url.pathname === HEALTH_PATH) {
        let responseBody = "";
        try {
          responseBody = (await result.clone().text()).slice(0, 800);
        } catch (error) {
          responseBody = `<response-body-read-failed:${error instanceof Error ? error.name : "UnknownError"}>`;
        }
        emit("worker_fetch_return", {
          status: result.status,
          responseBody,
          durationMs: Date.now() - startedAt,
        });
      } else {
        emit("worker_fetch_return", {
          status: result.status,
          durationMs: Date.now() - startedAt,
        });
      }
      return result;
    } catch (error) {
      emit("worker_fetch_throw", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        errorMessage: (error instanceof Error ? error.message : String(error)).slice(0, 400),
        durationMs: Date.now() - startedAt,
      });
      throw error;
    }
  },
};
