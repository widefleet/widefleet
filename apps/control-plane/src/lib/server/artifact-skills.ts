import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { createHash } from "node:crypto";
import { z } from "zod";
import { InvalidOperation } from "./errors.ts";
import type { ArtifactStorage } from "./storage.ts";

type Skills = z.infer<typeof contract.appSkills>;

// The app runtime reads published skills from this key in the same bucket. An
// artifact without skills has no object, so earlier artifacts need no change.
const skillsKey = (appId: string, artifactId: string) => `apps/${appId}/skills/${artifactId}.json`;

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const encodeSkills = (skills: Skills) => {
  const bytes = encoder.encode(JSON.stringify(skills));

  return { bytes, sha256: sha256(bytes) };
};

const conflict = () =>
  new InvalidOperation({
    code: "CONFLICT",
    message: "This upload session already contains different skills",
  });

/**
 * Stores an artifact's skills before its row is inserted, or confirms a retry
 * of the same upload session. Storage keeps the first object written under a
 * key, so a retry is accepted only with the same bytes, or, without skills,
 * when none were written.
 */
export const storeSkills = (
  storage: ArtifactStorage,
  appId: string,
  artifactId: string,
  encoded: ReturnType<typeof encodeSkills> | null,
) =>
  Result.gen(async function* () {
    const key = skillsKey(appId, artifactId);

    if (!encoded) {
      if (yield* Result.await(storage.exists(key))) return yield* conflict();

      return Result.ok(undefined);
    }

    yield* Result.await(storage.put(key, encoded.bytes, "application/json"));

    if (sha256(yield* Result.await(storage.get(key))) !== encoded.sha256) return yield* conflict();

    return Result.ok(undefined);
  });

/**
 * Confirms that an artifact already inserted carries exactly these skills. It
 * never writes: the artifact may already serve, so a retry cannot add skills.
 */
export const matchStoredSkills = (
  storage: ArtifactStorage,
  appId: string,
  artifactId: string,
  encoded: ReturnType<typeof encodeSkills> | null,
) =>
  Result.gen(async function* () {
    const key = skillsKey(appId, artifactId);
    const exists = yield* Result.await(storage.exists(key));

    if (!encoded) return exists ? yield* conflict() : Result.ok(undefined);

    if (!exists || sha256(yield* Result.await(storage.get(key))) !== encoded.sha256)
      return yield* conflict();

    return Result.ok(undefined);
  });

/** Reads the skills of an artifact; `null` when it publishes none. */
export const readSkills = (storage: ArtifactStorage, appId: string, artifactId: string) =>
  Result.gen(async function* () {
    const key = skillsKey(appId, artifactId);

    if (!(yield* Result.await(storage.exists(key)))) return Result.ok(null);
    const bytes = yield* Result.await(storage.get(key));
    const skills = contract.appSkills.safeParse(JSON.parse(decoder.decode(bytes)));

    return Result.ok(skills.success ? skills.data : null);
  });
