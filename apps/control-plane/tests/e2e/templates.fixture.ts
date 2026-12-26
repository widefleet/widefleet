import { existsSync } from "node:fs";
import { githubRepository, releaseArchive, sourceArchive } from "../github-repository.fixture.ts";
import { templateRepository } from "../template-repository.fixture.ts";

// An app its publisher releases on GitHub.
const publishedFiles = {
  "template.md":
    "---\nname: Lunch orders\ndescription: Collects lunch orders for the team.\n---\n## Set up\n\nOpen `https://YOUR-APP-HOST`.\n",
  "wrangler.jsonc":
    '{ "name": "orders", "main": "src/app.ts", "compatibility_date": "2026-10-01" }',
  "package.json": "{}",
  "src/app.ts": "export default {};\n",
};

const published = Promise.all([
  sourceArchive(publishedFiles),
  releaseArchive({
    "metadata.json": JSON.stringify({
      web: true,
      main_module: "worker.js",
      compatibility_date: "2026-10-01",
      assets: { binding: "ASSETS" },
    }),
    "documentation.json": '{"format":3,"entrypoints":[],"types":[]}',
    "modules/worker.js": "export default {};",
  }),
]).then(([source, build]) => githubRepository({ source, build, files: publishedFiles }));

const originalFetch = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));

  if (
    url.href ===
    "https://raw.githubusercontent.com/widefleet/widefleet/main/templates/unavailable/template.md"
  )
    return new Response(null, { status: 503 });

  const helpFixture =
    "https://raw.githubusercontent.com/widefleet/widefleet/main/templates/secret-help/";

  if (url.href.startsWith(helpFixture)) {
    if (url.href === helpFixture + "template.md")
      return new Response(`---
name: Secret help
description: A template with help for one credential.
secretHelp:
  CLIENT_ID: "Copy the ID from [OAuth clients](https://example.test/clients)."
---
Setup instructions.`);

    if (url.href === helpFixture + "wrangler.jsonc")
      return Response.json({ secrets: { required: ["CLIENT_ID", "CLIENT_SECRET"] } });

    return new Response(null, { status: 404 });
  }

  // A test creates this file to take the template list offline for its duration.
  const outage = process.env["TEMPLATE_OUTAGE"];

  if (
    outage &&
    url.href === "https://api.github.com/repos/widefleet/widefleet/contents/templates?ref=main" &&
    existsSync(outage)
  )
    return new Response(null, { status: 503 });

  if (/^\/(?:repos\/)?example-org\//i.test(url.pathname)) {
    const response = (await published)(new Request(input, init));

    if (response) return response;
  }

  return (await templateRepository(url)) ?? originalFetch(input, init);
};
