import {
  memorySkillFiles,
  SkillCatalogError,
  SkillsExtension,
  type SkillCatalog,
} from "@modelcontextprotocol/server/ext/skills";
import { appSkillFiles, appSkills } from "@platform/contracts";

/**
 * Checks an app's skill files the way the MCP server publishes them, and
 * returns what an artifact stores. Each top-level folder must be one valid
 * skill: a `SKILL.md` whose frontmatter names the folder and describes it.
 */
export const checkAppSkills = async (input: Record<string, string>) => {
  const parsed = appSkillFiles.safeParse(input);

  if (!parsed.success)
    throw new Error(
      `Invalid skills: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`,
    );

  // Sorted by path, so the same files always store the same bytes.
  const files = Object.fromEntries(
    Object.entries(parsed.data).toSorted(([left], [right]) => (left < right ? -1 : 1)),
  );

  let catalog: SkillCatalog;

  try {
    catalog = await SkillsExtension.load(memorySkillFiles(files), { strict: true });
  } catch (error) {
    if (!SkillCatalogError.isInstance(error)) throw error;

    throw new Error(
      `Invalid skills: ${error.problems.map((problem) => `${problem.path}: ${problem.message}`).join("; ")}`,
    );
  }

  const folders = new Set(Object.keys(files).map((path) => path.split("/")[0]));

  // A SKILL.md below a skill's folder would be served as a skill of its own.
  if (
    catalog.entries.length !== folders.size ||
    catalog.entries.some(
      (entry) => !folders.has(entry.uri.slice("skill://".length, -"/SKILL.md".length)),
    )
  )
    throw new Error("Invalid skills: each skill is one top-level folder of the skills directory");

  return appSkills.parse({
    format: 1,
    skills: catalog.entries.map((entry) => ({
      name: entry.frontmatter.name,
      description: entry.frontmatter.description,
    })),
    files,
  });
};
