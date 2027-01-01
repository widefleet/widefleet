import { execFile } from "node:child_process";
import { chmod, copyFile, cp, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { esbuildBinary, runPnpm } from "./cli-tools.ts";

const execute = promisify(execFile);

const root = fileURLToPath(new URL("../", import.meta.url));

export async function cliVersion(binary: string) {
  return (await execute(binary, ["--version"])).stdout.trim().replace(/^widefleet /, "");
}

export async function installCli(binary: string, version: string, directory: string) {
  const extension = process.platform === "win32" ? ".exe" : "";
  const executableName = `widefleet${extension}`;
  const bundlerName = `esbuild${extension}`;

  // Refuse to overwrite an existing installation.
  await mkdir(directory);

  const esbuild = esbuildBinary();

  const esbuildVersion = (await execute(esbuild, ["--version"])).stdout.trim();

  await copyFile(binary, join(directory, executableName));

  await copyFile(esbuild, join(directory, bundlerName));

  await chmod(join(directory, executableName), 0o755);

  await chmod(join(directory, bundlerName), 0o755);

  await writeFile(
    join(directory, "release.json"),
    JSON.stringify({ format: 1, version, esbuild_version: esbuildVersion }, null, 2) + "\n",
  );

  for (const [name, target] of [
    ["sveltekit", "starter"],
    ["tanstack-start", "starters/tanstack-start"],
  ] as const) {
    const source = join(root, "starters", name);
    const template = join(directory, target);

    await mkdir(template, { recursive: true });

    for (const file of [
      "src",
      "tools",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "tsconfig.json",
      "vite.config.ts",
      "wrangler.jsonc",
      "AGENTS.md",
      "LICENSE",
    ])
      await cp(join(source, file), join(template, file), { recursive: true });

    const entries = await readdir(source);

    if (entries.includes("README.md"))
      await copyFile(join(source, "README.md"), join(template, "README.md"));

    // Static files such as the app icon: `static` in SvelteKit, `public` in Vite apps.
    for (const assetDirectory of ["static", "public"])
      if (entries.includes(assetDirectory))
        await cp(join(source, assetDirectory), join(template, assetDirectory), { recursive: true });

    for (const file of [".gitattributes", ".gitignore", ".oxlintrc.json", ".oxfmtrc.json"])
      await copyFile(join(root, file), join(template, file));

    await cp(join(root, "tools/oxlint"), join(template, "tools/oxlint"), { recursive: true });

    // Verify each independent lockfile without resolving new versions during packaging.
    await runPnpm(
      ["install", "--lockfile-only", "--frozen-lockfile", "--ignore-scripts"],
      template,
    );
  }

  await cp(join(root, "crates/platform-cli/licenses"), join(directory, "licenses"), {
    recursive: true,
  });

  await copyFile(
    join(dirname(fileURLToPath(import.meta.resolve("esbuild/package.json"))), "LICENSE.md"),
    join(directory, "licenses/esbuild.txt"),
  );

  await copyFile(join(root, "LICENSE"), join(directory, "LICENSE"));

  return { executableName, bundlerName };
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: { binary: { type: "string" }, output: { type: "string" } },
  });

  if (!values.binary || !values.output) throw new Error("Pass --binary and --output");

  const binary = resolve(values.binary);
  await installCli(binary, await cliVersion(binary), resolve(values.output));
}
