import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { adaptV31RunnerSignalCandidates } from "../../src/signals/v31-runner-signal-adapter.mjs";

const inputPath = process.argv[2];
if (!inputPath) {
  process.stderr.write("Usage: node scripts/signals/preview_v31_runner_signal_export.mjs <runner-events.jsonl>\n");
  process.exitCode = 2;
} else {
  try {
    const absolutePath = resolve(inputPath);
    const source = await readFile(absolutePath, "utf8");
    const preview = adaptV31RunnerSignalCandidates(source);
    process.stdout.write(JSON.stringify({
      ...preview,
      sourceFileName: absolutePath.split(/[\\/]/).pop(),
    }, null, 2) + "\n");
  } catch (error) {
    process.stderr.write(`RUNNER_SIGNAL_PREVIEW_FAILED=${error instanceof Error ? error.message : "unknown_error"}\n`);
    process.exitCode = 1;
  }
}
