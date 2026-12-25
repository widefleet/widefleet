import { gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import { templateAppName, templateSources } from "../src/lib/server/app-templates.ts";
import { latestRelease } from "../src/lib/server/github-templates.ts";
import { readTarGz } from "../src/lib/server/tar.ts";
import {
  githubRepository,
  releaseArchive,
  releaseCommit,
  repositoryName,
  sourceArchive,
} from "./github-repository.fixture.ts";

afterEach(() => vi.restoreAllMocks());

const text = (files: Readonly<Record<string, Uint8Array>>) =>
  Object.fromEntries(
    Object.entries(files).map(([path, bytes]) => [path, new TextDecoder().decode(bytes)]),
  );

// Longer than a tar header's name, so each format stores it in its own way.
const longPath = `src/${"nested-directory/".repeat(8)}größe.ts`;

const files = {
  "template.md": "---\nname: Lunch orders\ndescription: Collects orders.\n---\n",
  "scripts/run.sh": "#!/bin/sh\n",
  [longPath]: "export {};\n",
};

const serve = (options: Partial<Parameters<typeof githubRepository>[0]> & { source: Buffer }) => {
  const respond = githubRepository({ files, ...options });

  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const response = respond(new Request(input, init));

    if (!response) throw new Error("Unexpected request");

    return response;
  });
};

it("reads a repository's source at its release and the build the release carries", async () => {
  const requests: Request[] = [];

  serve({
    source: await sourceArchive(files, { executable: "scripts/run.sh" }),
    build: await releaseArchive({
      "dist-worker/worker.js": "export default {};",
      [longPath]: "built",
    }),
    requests,
  });

  const result = (
    await templateSources({ GITHUB_TOKEN: "synthetic-token" }, "github/example-org/lunch.orders")
  ).unwrap();

  expect(result).toMatchObject({
    // As GitHub spells it, whatever the visitor typed.
    id: `github/${repositoryName}`,
    origin: `https://github.com/${repositoryName}`,
    commit: releaseCommit,
  });
  expect(text(result.files)).toEqual(files);
  expect([...result.executable]).toEqual(["scripts/run.sh"]);
  expect(text(result.build ?? {})).toEqual({
    "dist-worker/worker.js": "export default {};",
    [longPath]: "built",
  });

  // A token that can read private repositories must never fetch their contents.
  expect(
    requests
      .filter((request) => request.headers.has("authorization"))
      .every((request) => new URL(request.url).hostname === "api.github.com"),
  ).toBe(true);
});

it.each([
  [{ private: true }, "GitHub has no public repository example-org/lunch.orders"],
  [{ released: false }, "Example-Org/Lunch.Orders has no release to install"],
  [{}, "The latest release of Example-Org/Lunch.Orders has no widefleet.tar.gz to install"],
])("explains why a repository cannot be installed: %j", async (options, message) => {
  serve({ source: Buffer.alloc(0), ...options });

  const result = await latestRelease({}, "github/example-org/lunch.orders");

  expect(result.isErr() && result.error.message).toBe(message);
});

it("rejects links, which an installed app's repository does not hold", async () => {
  serve({
    source: await sourceArchive(files, { link: "guide.md" }),
    build: await releaseArchive({ "dist-worker/worker.js": "" }),
  });

  const result = await templateSources({}, `github/${repositoryName}`);

  expect(result.isErr() && result.error.message).toContain("guide.md, which is not a regular file");
});

it("limits a repository's source and build together", async () => {
  const half = "x".repeat(17 * 1024 * 1024);

  serve({
    source: await sourceArchive({ ...files, "large.txt": half }),
    build: await releaseArchive({ "dist-worker/worker.js": half }),
  });

  const result = await templateSources({}, `github/${repositoryName}`);

  expect(result.isErr() && result.error.message).toBe(
    "widefleet.tar.gz is not a gzipped tar archive or is too large",
  );
});

it.each(["gnu", "pax", "ustar"] as const)("reads %s archives", async (format) => {
  const path = format === "ustar" ? longPath.replace("größe", "size") : longPath;
  const archive = await releaseArchive({ [path]: "content", empty: "" }, format);

  const { entries } = (await readTarGz(new Response(archive), 1024 * 1024, "The archive")).unwrap();

  expect(
    text(
      Object.fromEntries(
        entries.flatMap((entry) => (entry.type === "file" ? [[entry.path, entry.bytes]] : [])),
      ),
    ),
  ).toEqual({ [path]: "content", empty: "" });
});

it("stops at the size limit and rejects damaged archives", async () => {
  const limit = 1024 * 1024;

  for (const archive of [
    gzipSync(new Uint8Array(limit + 1)),
    gzipSync(Buffer.from("not a tar archive".repeat(100))),
    Buffer.from("not gzipped"),
  ]) {
    const result = await readTarGz(new Response(archive), limit, "The archive");

    expect(result.isErr() && result.error.message).toBe(
      "The archive is not a gzipped tar archive or is too large",
    );
  }
});

it.each([
  ["gmail", "gmail"],
  [`github/${repositoryName}`, "lunch-orders"],
  ["github/example/2048", "app-2048"],
  ["github/example/mcp", "app-mcp"],
  ["github/example/_._", "app"],
  [`github/example/${"long-name-".repeat(8)}`, "long-name-long-name-long-name-long-name-long-nam"],
])("names the app of %s %s", (id, name) => {
  expect(templateAppName(id)).toBe(name);
});
