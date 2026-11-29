import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { onTestFinished } from "vitest";

const execute = promisify(execFile);

// A timed-out test must not keep sending requests after the next test resets
// the shared API fixture. Register cleanup for each command, including failures.
export function executeCli(
  file: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
) {
  const operation = execute(file, args, options);
  onTestFinished(async () => {
    if (operation.child.exitCode === null && operation.child.signalCode === null)
      operation.child.kill("SIGKILL");
    await operation.catch(() => undefined);
  });

  return operation;
}

// Release builds outside CI check npm for a newer CLI once a day. Record a
// fresh check without an answer so tests stay offline and print no hint.
export async function skipCliUpdateCheck(stateDirectory: string) {
  await mkdir(join(stateDirectory, "widefleet"), { recursive: true });
  await writeFile(
    join(stateDirectory, "widefleet", "update.json"),
    JSON.stringify({ checked_at: Math.floor(Date.now() / 1000), latest: null }),
  );
}
