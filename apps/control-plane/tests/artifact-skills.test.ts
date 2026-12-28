import { Result } from "better-result";
import { describe, expect, it } from "vitest";
import { assetSkills } from "../src/lib/server/artifact-skills.ts";

const encoder = new TextEncoder();

describe("Skills in static assets", () => {
  const read = (files: Record<string, Uint8Array>) => async (hash: string) =>
    Result.ok(files[hash] ?? new Uint8Array());

  const manifest = (paths: string[]) =>
    Object.fromEntries(paths.map((path) => [path, { hash: path, size: 1 }]));

  it("reads each skill under the prefix and leaves other assets out", async () => {
    const files = {
      "/.well-known/agent-skills/triage/SKILL.md": encoder.encode(
        "---\nname: triage\ndescription: Triage.\n---\n",
      ),
      "/index.html": encoder.encode("<h1>App</h1>"),
      // A discovery index beside the skill folders belongs to no skill.
      "/.well-known/agent-skills/index.json": encoder.encode("{}"),
    };

    const skills = (await assetSkills(manifest(Object.keys(files)), read(files))).unwrap();

    expect(skills?.skills).toEqual([{ name: "triage", description: "Triage." }]);
    expect(Object.keys(skills?.files ?? {})).toEqual(["triage/SKILL.md"]);
    expect((await assetSkills(manifest(["/index.html"]), read(files))).unwrap()).toBeNull();
  });

  it("rejects a skill file that is not UTF-8 text", async () => {
    const files = { "/.well-known/agent-skills/triage/logo.png": new Uint8Array([255, 216]) };

    expect(await assetSkills(manifest(Object.keys(files)), read(files))).toMatchObject({
      error: { code: "BAD_REQUEST" },
    });
  });
});
