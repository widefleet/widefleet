import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const execute = promisify(execFile);

const installer = fileURLToPath(new URL("../../../../tools/install-cli.ts", import.meta.url));

it("installs a local CLI without a publishable version or release archives", async () => {
  const directory = await mkdtemp(join(tmpdir(), "widefleet-install-"));
  const binary = join(directory, "fixture");
  const output = join(directory, "cli");

  try {
    await writeFile(binary, "#!/bin/sh\necho widefleet local-build\n", { mode: 0o755 });

    const install = () =>
      execute(process.execPath, [installer, "--binary", binary, "--output", output]);

    await install();
    expect((await readdir(output)).toSorted()).toEqual([
      "LICENSE",
      "esbuild",
      "licenses",
      "release.json",
      "starter",
      "starters",
      "widefleet",
    ]);
    const esbuild = await execute(join(output, "esbuild"), ["--version"]);
    expect(JSON.parse(await readFile(join(output, "release.json"), "utf8"))).toEqual({
      format: 1,
      version: "local-build",
      esbuild_version: esbuild.stdout.trim(),
    });
    expect((await execute(join(output, "widefleet"), ["--version"])).stdout.trim()).toBe(
      "widefleet local-build",
    );
    await expect(install()).rejects.toThrow("EEXIST");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 30_000);
