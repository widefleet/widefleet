import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { build } from "esbuild";
import { cliPlatform, cliPlatforms } from "./cli-platforms.ts";
import { cliDistTag } from "./cli-tools.ts";
import { cliVersion, installCli } from "./install-cli.ts";

const execute = promisify(execFile);

const root = fileURLToPath(new URL("../", import.meta.url));

const { values } = parseArgs({
  options: { binary: { type: "string" }, output: { type: "string", default: ".local/releases" } },
});

const platform = cliPlatform(process.platform, process.arch);

if (!values.binary)
  await execute(
    process.platform === "win32" ? "cargo" : "bash",
    [
      ...(process.platform === "win32" ? [] : ["tools/cargo.sh"]),
      "build",
      "--locked",
      "--release",
      "-p",
      "platform-cli",
    ],
    {
      cwd: root,
      maxBuffer: 16 * 1024 * 1024,
    },
  );

const binary = resolve(root, values.binary ?? `target/release/widefleet${platform.extension}`);

const version = await cliVersion(binary);

const tag = cliDistTag(version);

const name = `widefleet-cli-${version}-${platform.os}-${platform.cpu}`;

const output = resolve(root, values.output);

const release = join(output, name);

await mkdir(output, { recursive: true });

const { executableName, bundlerName } = await installCli(binary, version, release);

const installationGuide = await readFile(
  join(root, "apps/docs/docs/getting-started/installation.md"),
  "utf8",
);

await writeFile(
  join(release, "README.md"),
  installationGuide
    .replace(/^---\n[\s\S]*?\n---\n/, "# Install the Widefleet CLI\n")
    .replaceAll("](/", "](https://widefleet.com/docs/"),
);

const archive = `${name}.tar.gz`;

const npmDirectory = join(output, `${name}-npm`);

await mkdir(npmDirectory);

const npmPackage = join(npmDirectory, "package");

await cp(release, npmPackage, { recursive: true });

const metadata = {
  name: `widefleet-${platform.name}`,
  version,
  description: "Widefleet CLI with its Worker bundler and app starter",
  homepage: "https://widefleet.com",
  license: "MIT",
  exports: { "./widefleet": `./${executableName}`, "./package.json": "./package.json" },
  os: [platform.os],
  cpu: [platform.cpu],
  files: [
    executableName,
    bundlerName,
    "release.json",
    "starter",
    "starters",
    "licenses",
    "README.md",
    "LICENSE",
  ],
  repository: { type: "git", url: "git+https://github.com/widefleet/widefleet.git" },
  publishConfig: {
    registry: "https://registry.npmjs.org",
    access: "public",
    tag,
  },
};

if (platform.os === "linux") Object.assign(metadata, { libc: ["glibc"] });

await writeFile(join(npmPackage, "package.json"), JSON.stringify(metadata, null, 2) + "\n");

const launcherDirectory = join(output, `${name}-launcher`);

const launcherPackage = join(launcherDirectory, "package");

await mkdir(launcherDirectory);

await mkdir(join(launcherPackage, "bin"), { recursive: true });

await build({
  entryPoints: [join(root, "tools/cli-launcher.ts")],
  outfile: join(launcherPackage, "bin/widefleet.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22.18",
});

await chmod(join(launcherPackage, "bin/widefleet.mjs"), 0o755);

await copyFile(join(root, "LICENSE"), join(launcherPackage, "LICENSE"));

await copyFile(join(release, "README.md"), join(launcherPackage, "README.md"));

await writeFile(
  join(launcherPackage, "package.json"),
  JSON.stringify(
    {
      name: "widefleet",
      version,
      description: "Widefleet CLI with its Worker bundler and app starter",
      homepage: metadata.homepage,
      license: "MIT",
      type: "module",
      bin: { widefleet: "./bin/widefleet.mjs" },
      engines: { node: ">=22.18.0" },
      os: ["linux", "darwin", "win32"],
      cpu: ["x64", "arm64"],
      files: ["bin", "README.md", "LICENSE"],
      optionalDependencies: Object.fromEntries(
        cliPlatforms.map((entry) => [`widefleet-${entry.name}`, version]),
      ),
      repository: metadata.repository,
      publishConfig: metadata.publishConfig,
    },
    null,
    2,
  ) + "\n",
);

// Pack the explicit release tree directly: npm pack's ignore rules would remove
// starter files such as .gitignore. Both archives must preserve the whole template.
for (const item of [
  { file: archive, directory: output, entry: name },
  {
    file: `widefleet-${platform.name}-${version}.tgz`,
    directory: npmDirectory,
    entry: "package",
  },
  { file: `widefleet-${version}.tgz`, directory: launcherDirectory, entry: "package" },
]) {
  // A second target may share this output directory; never replace existing artifacts.
  await writeFile(join(output, item.file), "", { flag: "wx" });

  await execute(
    "tar",
    [
      ...(process.platform === "linux"
        ? ["--sort=name", "--mtime=@0", "--owner=0", "--group=0", "--numeric-owner"]
        : []),
      "-czf",
      item.file,
      "-C",
      item.directory,
      item.entry,
    ],
    { cwd: output },
  );

  const digest = createHash("sha256")
    .update(await readFile(join(output, item.file)))
    .digest("hex");

  await writeFile(join(output, `${item.file}.sha256`), `${digest}  ${item.file}\n`);
}

// Keep stdout compatible with callers that consume the release archive path.
console.info(join(output, archive));
