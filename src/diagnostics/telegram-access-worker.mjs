import { createTelegramAccessDiagnosticHandler } from "./telegram-access-handler.mjs";

const handle = createTelegramAccessDiagnosticHandler();

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};
