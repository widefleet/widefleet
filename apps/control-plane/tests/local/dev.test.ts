import { execFile } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);

it.each([
  ["linux/x86_64", true],
  ["linux/amd64", true],
  ["linux/aarch64", true],
  ["linux/arm64", true],
  ["linux/armv7l", false],
  ["windows/arm64", false],
] as const)("checks the Docker engine before building on %s", async (engine, supported) => {
  const directory = await mkdtemp(join(tmpdir(), "widefleet-demo-"));

  try {
    await copyFile(new URL("../../../../dev", import.meta.url), join(directory, "dev"));
    await writeFile(
      join(directory, "docker"),
      `#!/bin/sh
case "$1" in
  container) exit 1 ;;
  info) echo "$ENGINE" ;;
  build) echo "Building runtime" >&2; exit 42 ;;
  *) exit 2 ;;
esac
`,
      { mode: 0o755 },
    );

    const start = execute("bash", ["dev", "up"], {
      cwd: directory,
      env: { ...process.env, ENGINE: engine, PATH: `${directory}:${process.env["PATH"]}` },
    });

    await expect(start).rejects.toMatchObject(
      supported
        ? { code: 42, stderr: "Building runtime\n" }
        : {
            code: 1,
            stderr: `The local demo requires a Linux x86-64 or ARM64 Docker engine. Found ${engine}.\n`,
          },
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
