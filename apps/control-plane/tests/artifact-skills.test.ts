import { describe, expect, it } from "vitest";
import { encodeSkills, readSkills, storeSkills } from "../src/lib/server/artifact-skills.ts";
import { createArtifactStorage } from "../src/lib/server/artifact-storage.ts";
import { memoryStorage } from "./memory-storage.fixture.ts";

const skills = (description: string) =>
  encodeSkills({
    format: 1,
    skills: [{ name: "triage", description }],
    files: { "triage/SKILL.md": `---\nname: triage\ndescription: ${description}\n---\n` },
  });

describe("Artifact skills storage", () => {
  const appId = crypto.randomUUID();

  it("accepts a retried publish only with the skills it first wrote", async () => {
    const storage = createArtifactStorage(memoryStorage());
    const artifactId = crypto.randomUUID();
    const first = skills("First attempt.");

    (await storeSkills(storage, appId, artifactId, first)).unwrap();
    (await storeSkills(storage, appId, artifactId, first)).unwrap();

    for (const retry of [skills("Second attempt."), null])
      expect(await storeSkills(storage, appId, artifactId, retry)).toMatchObject({
        error: { code: "CONFLICT" },
      });

    expect((await readSkills(storage, appId, artifactId)).unwrap()).toMatchObject({
      skills: [{ name: "triage", description: "First attempt." }],
    });
  });

  it("reads an artifact without skills as none", async () => {
    const storage = createArtifactStorage(memoryStorage());
    const artifactId = crypto.randomUUID();

    (await storeSkills(storage, appId, artifactId, null)).unwrap();
    expect((await readSkills(storage, appId, artifactId)).unwrap()).toBeNull();
  });
});
