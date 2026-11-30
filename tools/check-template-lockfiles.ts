// Every template is installed as a standalone project: an installed app's
// repository holds the template with its own pnpm-lock.yaml, and builds run
// `pnpm install --frozen-lockfile` in it. This fails when a template has no
// lockfile or its lockfile no longer matches its package.json,
// pnpm-workspace.yaml or patches. Each template is checked in a copy outside
// this repository, as an installed app sees it, so no parent workspace applies.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dirname, "..", "templates");

const templates = readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() && existsSync(join(root, entry.name, "package.json")) ? [entry.name] : [],
);

const scratch = mkdtempSync(join(tmpdir(), "widefleet-template-lockfiles-"));

// The files Git would commit for the template: tracked and new files, without ignored ones.
const projectFiles = (directory: string) =>
  spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "."], {
    cwd: directory,
    encoding: "utf8",
  })
    .stdout.split("\0")
    .filter((path) => path !== "" && existsSync(join(directory, path)));

try {
  const failures = templates.flatMap((template) => {
    const directory = join(root, template);

    if (!existsSync(join(directory, "pnpm-lock.yaml")))
      return [`${template}: pnpm-lock.yaml is missing`];

    const copy = join(scratch, template);

    for (const path of projectFiles(directory)) {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      cpSync(join(directory, path), join(copy, path));
    }

    const result = spawnSync("pnpm", ["install", "--lockfile-only", "--frozen-lockfile"], {
      cwd: copy,
      encoding: "utf8",
    });

    return result.status === 0 ? [] : [`${template}:\n${result.stdout}${result.stderr}`];
  });

  if (failures.length > 0) {
    console.error(failures.join("\n\n"));
    console.error(
      "\nUpdate a template's lockfile by running `pnpm install --lockfile-only` in its directory.",
    );
    process.exitCode = 1;
  } else console.log(`${templates.length} template lockfiles are up to date`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
