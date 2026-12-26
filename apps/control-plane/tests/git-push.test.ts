import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it } from "vitest";
import { pushCommit } from "../src/lib/server/git-push.ts";
import { createGitServer, git } from "./git-server.fixture.ts";

const run = promisify(execFile);

let server: Awaited<ReturnType<typeof createGitServer>>;

let checkouts: string;

beforeAll(async () => {
  server = await createGitServer();
  checkouts = await mkdtemp(join(tmpdir(), "widefleet-checkouts-"));
});

afterAll(async () => {
  await server?.close();
  await rm(checkouts, { recursive: true, force: true });
});

const encoder = new TextEncoder();

// Every byte value, as binary static assets contain them.
const binary = Uint8Array.from({ length: 256 }, (_, index) => index);

const regular = "100644" as const;

const files = [
  { path: "package.json", bytes: encoder.encode('{ "name": "app" }\n'), mode: regular },
  { path: "src/app.ts", bytes: encoder.encode("export default {};\n"), mode: regular },
  // A file sorts before a directory whose name it prefixes, as Git orders them.
  { path: "src.ts", bytes: encoder.encode("export {};\n"), mode: regular },
  { path: "src/nested/deep.ts", bytes: encoder.encode("export {};\n"), mode: regular },
  {
    path: "scripts/run.sh",
    bytes: encoder.encode("#!/bin/sh\necho run\n"),
    mode: "100755" as const,
  },
  { path: "public/icon.png", bytes: binary, mode: regular },
  { path: "empty.txt", bytes: new Uint8Array(), mode: regular },
  { path: "docs/app.ts", bytes: encoder.encode("../src/app.ts"), mode: "120000" as const },
];

const author = { name: "Widefleet", email: "noreply@widefleet.app", time: 1_800_000_000 };

it("writes a commit that Git reads exactly as a local commit of the files", async () => {
  const id = crypto.randomUUID();
  await server.source.create(id);

  const commit = await pushCommit(await server.source.credential(id, "write"), "main", files, {
    message: "Install the template",
    author,
  });

  expect(await server.source.head(id, "main")).toBe(commit);
  await git("--git-dir", server.directory(id), "fsck", "--strict", "--no-dangling");

  const checkout = join(checkouts, id);
  await git("clone", "--quiet", server.remote(id), checkout);

  expect(await git("-C", checkout, "log", "--format=%an <%ae> %at %s")).toBe(
    "Widefleet <noreply@widefleet.app> 1800000000 Install the template",
  );
  expect(new Uint8Array(await readFile(join(checkout, "public/icon.png")))).toEqual(binary);
  expect((await stat(join(checkout, "scripts/run.sh"))).mode & 0o111).not.toBe(0);
  expect((await stat(join(checkout, "src/app.ts"))).mode & 0o111).toBe(0);
  expect(await readlink(join(checkout, "docs/app.ts"))).toBe("../src/app.ts");

  // Git computes the same commit from the same files, author and message.
  const local = join(checkouts, `${id}-local`);
  await git("init", "--quiet", "--initial-branch=main", local);

  for (const file of files) {
    await mkdir(dirname(join(local, file.path)), { recursive: true });

    if (file.mode === "120000")
      await symlink(new TextDecoder().decode(file.bytes), join(local, file.path));
    else
      await writeFile(join(local, file.path), file.bytes, {
        mode: file.mode === "100755" ? 0o755 : 0o644,
      });
  }

  await git("-C", local, "add", "--all");
  const tree = await git("-C", local, "write-tree");
  const date = `${author.time} +0000`;

  expect(
    (
      await run("git", ["-C", local, "commit-tree", tree, "-m", "Install the template"], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: author.name,
          GIT_AUTHOR_EMAIL: author.email,
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_NAME: author.name,
          GIT_COMMITTER_EMAIL: author.email,
          GIT_COMMITTER_DATE: date,
        },
      })
    ).stdout.trim(),
  ).toBe(commit);
});

it("commits on top of the branch's current commit", async () => {
  const id = crypto.randomUUID();
  await server.source.create(id);
  const credential = await server.source.credential(id, "write");

  const first = await pushCommit(credential, "main", files.slice(0, 2), {
    message: "First",
    author,
  });

  const second = await pushCommit(credential, "main", files.slice(0, 3), {
    message: "Second",
    author,
  });

  expect(await server.source.head(id, "main")).toBe(second);
  expect(await git("--git-dir", server.directory(id), "rev-parse", "main^")).toBe(first);
  await git("--git-dir", server.directory(id), "fsck", "--strict", "--no-dangling");
});

it("fails without a write credential", async () => {
  const id = crypto.randomUUID();
  await server.source.create(id);

  await expect(
    pushCommit(await server.source.credential(id, "read"), "main", files.slice(0, 1), {
      message: "First",
      author,
    }),
  ).rejects.toThrow("HTTP 401");
  expect(await server.source.head(id, "main")).toBe(null);
});
