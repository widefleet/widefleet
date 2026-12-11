import { memorySkillFiles, SkillsExtension } from "@modelcontextprotocol/server/ext/skills";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";

export const mcpInstructions = [
  "Widefleet builds, deploys and runs your organization's internal apps,",
  "which connect company systems and work tools such as issue trackers, email, CRM and analytics.",
  "Search it before saying a tool or service is not connected.",
  "Use the APIs of running apps by finding methods with search, reading them with describe, then using call or execute.",
  "Search also returns skills that apps publish about using their methods; read a matching skill with the skills tool before calling the app.",
  "Apps are built and deployed with the Widefleet CLI in your shell.",
  "If the CLI has no session, run the command that cli_login returns instead of asking the user to sign in.",
  "If an app or preview in a browser you control redirects you to a sign-in page, call browser_login with the app's URL and open the returned link there.",
  "Follow the CLI workflow at https://widefleet.com/SKILL.md to build, change or deploy an app.",
  "Before writing an app's code, read the apps and connections skills",
  "(the skills tool, or skill://apps/SKILL.md and skill://connections/SKILL.md).",
].join(" ");

/** Widefleet's own skills, which the runtime build embeds. */
export interface PlatformSkills {
  catalog: () => Promise<SkillCatalog>;
  files: Record<string, string>;
}

/** Widefleet's own skills by skill name, as the build embeds them. */
export const platformSkills = (skills: Record<string, string>): PlatformSkills => {
  const files = Object.fromEntries(
    Object.entries(skills).map(([name, source]) => [`${name}/SKILL.md`, source]),
  );

  let catalog: Promise<SkillCatalog> | undefined;

  return {
    catalog: () => (catalog ??= SkillsExtension.load(memorySkillFiles(files), { strict: true })),
    files,
  };
};
