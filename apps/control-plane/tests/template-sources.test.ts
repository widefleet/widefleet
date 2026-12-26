import { afterEach, expect, it, vi } from "vitest";
import { templateSources } from "../src/lib/server/app-templates.ts";

const commit = "0123456789abcdef0123456789abcdef01234567";

const repository = (entries: { path: string; type: string; mode: string }[]) =>
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(input instanceof Request ? input.url : String(input));

    if (url.pathname === "/repos/widefleet/widefleet/commits/main")
      return Response.json({ sha: commit });

    if (url.pathname === `/repos/widefleet/widefleet/git/trees/${commit}`)
      return Response.json({ truncated: false, tree: entries });

    // The file's path, as GitHub serves it, decoded.
    return new Response(decodeURIComponent(url.pathname));
  });

afterEach(() => vi.restoreAllMocks());

it("reads every file of a template at the current commit, with paths as GitHub names them", async () => {
  const fetches = repository([
    { path: "templates/notes", type: "tree", mode: "040000" },
    { path: "templates/notes/template.md", type: "blob", mode: "100644" },
    { path: "templates/notes/public/a#b?c.svg", type: "blob", mode: "100644" },
    { path: "templates/notes/scripts/run.sh", type: "blob", mode: "100755" },
    { path: "templates/other/template.md", type: "blob", mode: "100644" },
  ]);

  const result = (await templateSources({}, "notes")).unwrap();
  const decoder = new TextDecoder();

  expect(result.commit).toBe(commit);
  expect(
    Object.fromEntries(
      Object.entries(result.files).map(([path, bytes]) => [path, decoder.decode(bytes)]),
    ),
  ).toEqual({
    "template.md": `/widefleet/widefleet/${commit}/templates/notes/template.md`,
    "public/a#b?c.svg": `/widefleet/widefleet/${commit}/templates/notes/public/a#b?c.svg`,
    "scripts/run.sh": `/widefleet/widefleet/${commit}/templates/notes/scripts/run.sh`,
  });
  expect(Object.fromEntries(result.modes)).toEqual({
    "template.md": "100644",
    "public/a#b?c.svg": "100644",
    "scripts/run.sh": "100755",
  });
  expect(fetches.mock.calls.map(([input]) => new Request(input).url)).toContain(
    `https://raw.githubusercontent.com/widefleet/widefleet/${commit}/templates/notes/public/a%23b%3Fc.svg`,
  );
});

it("rejects files an app repository cannot hold as regular files", async () => {
  repository([
    { path: "templates/notes/template.md", type: "blob", mode: "100644" },
    { path: "templates/notes/link", type: "blob", mode: "120000" },
  ]);

  const result = await templateSources({}, "notes");

  expect(result.isErr() && result.error.message).toBe(
    "The template contains link, which is not a regular file",
  );
});
