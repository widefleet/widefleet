import * as contract from "@platform/contracts";
import { checkAppSkills } from "@platform/app-runtime/skills";
import { Result } from "better-result";
import { z } from "zod";
import { InvalidOperation } from "./errors.ts";
import type { ArtifactStorage } from "./storage.ts";

type Skills = z.infer<typeof contract.appSkills>;

// The app runtime reads published skills from this key in the same bucket. An
// artifact without skills has no object, so earlier artifacts need no change.
const skillsKey = (appId: string, artifactId: string) => `apps/${appId}/skills/${artifactId}.json`;

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const strictDecoder = new TextDecoder("utf-8", { fatal: true });

const invalid = (message: string) => new InvalidOperation({ code: "BAD_REQUEST", message });

/**
 * The skills an artifact's static assets hold under the skills prefix, checked
 * as MCP clients read them; `null` when it holds none. Hidden files, such as a
 * copied `.DS_Store`, are left out.
 */
export const assetSkills = (
  manifest: z.infer<typeof contract.assetManifest>,
  read: (hash: string) => Promise<Result<Uint8Array, unknown>>,
) =>
  Result.gen(async function* () {
    const files: Record<string, string> = {};

    for (const [path, { hash }] of Object.entries(manifest)) {
      if (!path.startsWith(contract.appSkillsAssetPrefix)) continue;
      const name = path.slice(contract.appSkillsAssetPrefix.length);

      // Files beside the skill folders, such as a discovery index.json, belong to no skill.
      if (!name.includes("/") || name.split("/").some((part) => part.startsWith("."))) continue;
      const bytes = await read(hash);

      if (bytes.isErr())
        return yield* new InvalidOperation({
          code: "CONFLICT",
          message: "Upload all missing assets before publishing the worker",
        });

      const text = Result.try(() => strictDecoder.decode(bytes.value));

      if (text.isErr()) return yield* invalid(`Skill files must be UTF-8 text: ${path}`);
      files[name] = text.value;
    }

    if (!Object.keys(files).length) return Result.ok(null);

    const checked = await Result.tryPromise(() => checkAppSkills(files));

    if (checked.isErr())
      return yield* invalid(
        checked.error.cause instanceof Error ? checked.error.cause.message : "Invalid skills",
      );

    return Result.ok(checked.value);
  });

/** Stores an artifact's skills before its row is inserted. They follow from its assets alone. */
export const storeSkills = (
  storage: ArtifactStorage,
  appId: string,
  artifactId: string,
  skills: Skills,
) =>
  storage.put(
    skillsKey(appId, artifactId),
    encoder.encode(JSON.stringify(skills)),
    "application/json",
  );

/** Reads the skills of an artifact; `null` when it publishes none. */
export const readSkills = (storage: ArtifactStorage, appId: string, artifactId: string) =>
  Result.gen(async function* () {
    const key = skillsKey(appId, artifactId);

    if (!(yield* Result.await(storage.exists(key)))) return Result.ok(null);
    const bytes = yield* Result.await(storage.get(key));
    const skills = contract.appSkills.safeParse(JSON.parse(decoder.decode(bytes)));

    return Result.ok(skills.success ? skills.data : null);
  });
