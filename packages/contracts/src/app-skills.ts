import { z } from "zod";
import { userConnectionEntrypoint } from "./user-connections.ts";

/**
 * The worker upload part that carries an app's skills. Module names cannot use
 * the platform prefix, so it never collides with a module.
 */
export const appSkillsPart = "__widefleet_skills";

/** The directory of an app project that holds its skills, one folder per skill. */
export const appSkillsDirectory = "skills";

/**
 * Limits of the skills one artifact carries. Agents read a skill file in one
 * MCP tool result, so a file stays well below that result's limit, and all
 * skills of an app together stay small enough to list and validate per upload.
 */
export const appSkillLimits = {
  skills: 16,
  filesPerSkill: 32,
  fileBytes: 256 * 1024,
  totalBytes: 1024 * 1024,
} as const;

const encoder = new TextEncoder();

// A folder or file name: no hidden files, no traversal, nothing a URI must escape.
const segment = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/;

/** Whether a path names a file inside a skill folder, such as `triage/SKILL.md`. */
export const isAppSkillPath = (path: string) => {
  const parts = path.split("/");

  return path.length <= 512 && parts.length >= 2 && parts.every((part) => segment.test(part));
};

/**
 * The files of an app's skills, by path relative to the skills directory. Each
 * top-level folder is one skill with its `SKILL.md`; other files are references.
 */
export const appSkillFiles = z.record(z.string(), z.string()).superRefine((files, context) => {
  const paths = Object.keys(files);
  const skills = new Map<string, number>();
  let total = 0;

  for (const path of paths) {
    if (!isAppSkillPath(path)) {
      context.addIssue({
        code: "custom",
        message: `${path} must be inside a skill folder, with names of letters, digits, dots, hyphens and underscores that do not start with a dot`,
      });
      continue;
    }

    const [skill = ""] = path.split("/");
    const bytes = encoder.encode(files[path]).byteLength;

    skills.set(skill, (skills.get(skill) ?? 0) + 1);
    total += bytes;

    if (bytes > appSkillLimits.fileBytes)
      context.addIssue({
        code: "custom",
        message: `${path} exceeds ${appSkillLimits.fileBytes / 1024} KiB`,
      });
  }

  if (total > appSkillLimits.totalBytes)
    context.addIssue({
      code: "custom",
      message: `Skills exceed ${appSkillLimits.totalBytes / 1024 / 1024} MiB together`,
    });

  if (skills.size > appSkillLimits.skills)
    context.addIssue({
      code: "custom",
      message: `An app can publish at most ${appSkillLimits.skills} skills`,
    });

  for (const [skill, count] of skills) {
    if (!Object.hasOwn(files, `${skill}/SKILL.md`))
      context.addIssue({ code: "custom", message: `${skill} has no SKILL.md` });

    if (count > appSkillLimits.filesPerSkill)
      context.addIssue({
        code: "custom",
        message: `${skill} has more than ${appSkillLimits.filesPerSkill} files`,
      });
  }
});

/** The upload part's content. Publishing checks the files with `appSkillFiles` and reports what is wrong. */
export const appSkillsUpload = z.strictObject({ files: z.record(z.string(), z.string()) });

/** What lists and search show of a skill: its `SKILL.md` frontmatter name and description. */
export const appSkillSummary = z.strictObject({
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(1024),
});

/** The skills an artifact publishes, as the runtime reads them. */
export const appSkills = z.strictObject({
  format: z.literal(1),
  skills: z.array(appSkillSummary).max(appSkillLimits.skills),
  files: appSkillFiles,
});

/**
 * Skills explain how to combine an app's methods, so only an app that offers
 * methods to callers publishes them. The personal connection entrypoint is
 * Widefleet's own.
 */
export const publishesSkills = (
  documentation: { entrypoints: { name: string; methods: unknown[] }[] } | null,
) =>
  documentation?.entrypoints.some(
    (entry) => entry.name !== userConnectionEntrypoint && entry.methods.length > 0,
  ) ?? false;
