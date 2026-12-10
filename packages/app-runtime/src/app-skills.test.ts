import { appSkillLimits } from "@platform/contracts";
import { describe, expect, it } from "vitest";
import { checkAppSkills } from "./app-skills.ts";

const skill = (name: string, description = "Moves issues between statuses.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n`;

describe("App skills", () => {
  it("returns each skill's name and description with its files", async () => {
    const files = {
      "move-issues/SKILL.md": skill("move-issues"),
      "move-issues/references/transitions.md": "Read the transitions first.",
      "triage/SKILL.md": skill("triage", "Triages new issues."),
    };

    expect(await checkAppSkills(files)).toEqual({
      format: 1,
      skills: [
        { name: "move-issues", description: "Moves issues between statuses." },
        { name: "triage", description: "Triages new issues." },
      ],
      files,
    });
  });

  it.each([
    ["a name other than its folder", { "triage/SKILL.md": skill("move-issues") }, "must match"],
    ["no frontmatter", { "triage/SKILL.md": "# Triage" }, "---"],
    ["a folder without SKILL.md", { "triage/notes.md": "Notes" }, "triage has no SKILL.md"],
    [
      "a skill nested in another",
      { "triage/SKILL.md": skill("triage"), "triage/inner/SKILL.md": skill("inner") },
      "one top-level folder",
    ],
    ["a hidden file", { "triage/SKILL.md": skill("triage"), "triage/.env": "x" }, "inside a skill"],
    ["a file outside a skill", { "SKILL.md": skill("triage") }, "inside a skill"],
    [
      "too many skills",
      Object.fromEntries(
        Array.from({ length: appSkillLimits.skills + 1 }, (_, index) => [
          `skill-${index}/SKILL.md`,
          skill(`skill-${index}`),
        ]),
      ),
      "at most",
    ],
    [
      "an oversized file",
      { "triage/SKILL.md": skill("triage") + "x".repeat(appSkillLimits.fileBytes) },
      "exceeds",
    ],
  ])("rejects %s with the reason", async (_, files, reason) => {
    await expect(checkAppSkills(files)).rejects.toThrow(reason);
  });
});
