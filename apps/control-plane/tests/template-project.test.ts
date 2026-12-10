import { describe, expect, it } from "vitest";
import { hashAsset } from "../src/lib/server/asset-hash.ts";
import {
  buildInput,
  declaredSecrets,
  namedProject,
  projectSkills,
  templateProject,
} from "../src/lib/server/template-project.ts";

const encoder = new TextEncoder();

const icon = Uint8Array.from([0, 159, 146, 150, 255]);

type Assets = { directory: string; binding?: string } | undefined;

const project = (assets: Assets, extra: Record<string, Uint8Array> = {}) => ({
  "wrangler.jsonc": encoder.encode(
    `// A comment, as in templates.\n${JSON.stringify({ main: "src/app.ts", assets })}`,
  ),
  "src/app.ts": encoder.encode("export default {};\n"),
  ...extra,
});

describe("template projects", () => {
  it("separates static assets from the sources the builder bundles", () => {
    const result = templateProject(
      project(
        { directory: "./public/", binding: "STATIC" },
        { "public/favicon.png": icon, "public/nested/copy.png": icon },
      ),
    ).unwrap();

    expect(Object.keys(result.sources).sort()).toEqual(["src/app.ts", "wrangler.jsonc"]);
    expect(result.assets.binding).toBe("STATIC");

    // Binary bytes stay intact, and identical files are stored once.
    const hash = hashAsset("/favicon.png", icon);
    expect(result.assets.manifest).toEqual({
      "/favicon.png": { hash, size: icon.byteLength },
      "/nested/copy.png": { hash: hashAsset("/nested/copy.png", icon), size: icon.byteLength },
    });
    expect(result.assets.bytes.get(hash)).toEqual(icon);
  });

  it("bundles every file of a template without static assets", () => {
    const result = templateProject(project(undefined, { "public/favicon.png": icon })).unwrap();

    expect(Object.keys(result.sources)).toContain("public/favicon.png");
    expect(result.assets).toMatchObject({ binding: "ASSETS", manifest: {} });
  });

  it.each([
    [{ directory: "../shared", binding: "ASSETS" }, {}, "must be inside the template"],
    [{ directory: ".", binding: "ASSETS" }, {}, "must be inside the template"],
    [{ directory: "public", binding: "STATIC-FILES" }, {}, "binding name of letters"],
    [{ directory: "public" }, {}, "need a directory and a binding name"],
    [
      { directory: "public", binding: "ASSETS" },
      { "public/.assetsignore": encoder.encode("*.map") },
      "ignore rules are not supported",
    ],
    [
      { directory: "public", binding: "ASSETS" },
      { "public/app.js.map": encoder.encode("{}") },
      "Source maps in static assets",
    ],
    [
      { directory: "public", binding: "ASSETS" },
      { "public/large.bin": new Uint8Array(25 * 1024 * 1024 + 1) },
      "exceeds 25 MiB",
    ],
  ])("rejects unsupported static assets: %j", (assets, extra, message) => {
    const result = templateProject(project(assets, extra));

    expect(result.isErr() && result.error.message).toContain(message);
  });

  it("reads the secrets a Wrangler file requires and leaves invalid lists to the builder", () => {
    expect(
      declaredSecrets(
        '// A comment\n{ "secrets": { "required": ["CLIENT_ID", "CLIENT_SECRET"] } }',
      ),
    ).toEqual(["CLIENT_ID", "CLIENT_SECRET"]);

    for (const wrangler of [
      undefined,
      "{}",
      '{ "secrets": {} }',
      '{ "secrets": { "required": ["client-id"] } }',
      "not JSON",
    ])
      expect(declaredSecrets(wrangler)).toEqual([]);
  });

  it("names the project as the app, keeping the Wrangler file's comments and layout", () => {
    const decoder = new TextDecoder();

    const named = (wrangler: string) =>
      namedProject({ "wrangler.jsonc": encoder.encode(wrangler) }, "code-reader").map((files) =>
        decoder.decode(files["wrangler.jsonc"]),
      );

    const wrangler = `{
  // The Worker's name.
  "name"  :  "github", /* after */
  "main": "src/app.ts",
}
`;

    expect(named(wrangler).unwrap()).toBe(
      wrangler.replace('"name"  :  "github"', '"name": "code-reader"'),
    );

    // A file whose first name is not the Worker's cannot name the app.
    expect(named('{ "assets": { "name": "nested" }, "main": "src/app.ts" }').isErr()).toBe(true);
    expect(
      namedProject({ "src/app.ts": encoder.encode("export default {};\n") }, "code-reader").isErr(),
    ).toBe(true);
  });

  it("builds without tests", () => {
    expect(
      Object.keys(
        buildInput({
          "src/app.ts": new Uint8Array(),
          "src/app.test.ts": new Uint8Array(),
          "tests/app.ts": new Uint8Array(),
          "src/__tests__/case.ts": new Uint8Array(),
          "pnpm-lock.yaml": new Uint8Array(),
        }),
      ),
    ).toEqual(["src/app.ts", "pnpm-lock.yaml"]);
  });

  it("publishes the skills directory as the CLI collects it", () => {
    expect(projectSkills(project(undefined)).unwrap()).toBeNull();
    expect(
      projectSkills(
        project(undefined, {
          "skills/triage/SKILL.md": encoder.encode("Skill"),
          "skills/triage/references/states.md": encoder.encode("States"),
          "skills/triage/.DS_Store": new Uint8Array([255]),
          "src/skills/helper.ts": encoder.encode("export {};"),
        }),
      ).unwrap(),
    ).toEqual({ "triage/SKILL.md": "Skill", "triage/references/states.md": "States" });
    expect(projectSkills(project(undefined, { "skills/triage/logo.png": icon })).isErr()).toBe(
      true,
    );
  });
});
