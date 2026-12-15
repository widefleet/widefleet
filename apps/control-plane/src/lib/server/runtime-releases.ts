import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { InvalidOperation, StorageUnavailable } from "./errors.ts";
import { loadPackage, savePackage, verifyModules } from "./package-storage.ts";
import type { Principal } from "./identity.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import { runtimeReleases } from "./schema.ts";
import type { ArtifactStorage } from "./storage.ts";
import type { Transaction } from "./transactions.ts";

export const runtimeReference = z.strictObject({
  version: contract.runtimeVersion,
  checksum: contract.checksum,
});

export const saveRuntime = async (
  transaction: Transaction,
  storage: Pick<ArtifactStorage, "put">,
  release: z.infer<typeof contract.runtimeRelease>,
) => {
  contract.runtimeRelease.parse(release);
  verifyModules(release);
  const bytes = Buffer.from(JSON.stringify(release));
  const checksum = createHash("sha256").update(bytes).digest("hex");

  const [existing] = await transaction
    .select()
    .from(runtimeReleases)
    .where(eq(runtimeReleases.version, release.version));

  if (existing && existing.checksum !== checksum)
    throw new InvalidOperation({
      code: "CONFLICT",
      message: "Runtime versions are immutable; publish a new version",
    });

  // Complete immutable storage before committing a database reference.
  await savePackage(storage, release);
  await transaction
    .insert(runtimeReleases)
    .values({ version: release.version, checksum })
    .onConflictDoNothing();

  return { version: release.version, checksum };
};

export const loadRuntime = async (
  storage: ArtifactStorage,
  input: z.infer<typeof runtimeReference>,
) => {
  const reference = runtimeReference.parse(input);
  const runtime = contract.runtimeRelease.parse(await loadPackage(storage, reference.checksum));

  if (runtime.version !== reference.version)
    throw new StorageUnavailable({ message: "Runtime artifact version mismatch", cause: null });

  return { runtime };
};

export type RuntimeVersions = () => Promise<string[]>;

const imageOnly = (principal: Principal) =>
  Result.err(
    new InvalidOperation(
      principal.admin
        ? {
            code: "CONFLICT",
            message:
              "Self-hosted runtime versions are managed by the container image. Change the runtime image in Helm or Docker Compose.",
          }
        : { code: "FORBIDDEN", message: "Administrator permission is required" },
    ),
  );

export const createRuntimeReleaseService = (
  execution?: HostedExecution,
  versions?: RuntimeVersions,
) => ({
  read: async (principal: Principal) => {
    if (execution) return execution.runtime.read(principal);

    if (!principal.admin)
      return Result.err(
        new InvalidOperation({
          code: "FORBIDDEN",
          message: "Administrator permission is required",
        }),
      );
    const active = (await versions?.()) ?? [];
    const version = active.length === 1 ? active[0] : null;

    return Result.ok(
      contract.runtimeStatus.parse({
        desiredVersion: null,
        jobId: null,
        activeVersion: version,
        state: version ? "succeeded" : active.length ? "running" : "pending",
        message: version
          ? "Managed by the runtime container image."
          : active.length
            ? "Connected replicas are running different runtime images."
            : "No runtime connected.",
        versions: active,
      }),
    );
  },
  install: async (principal: Principal, release: z.infer<typeof contract.runtimeRelease>) =>
    execution ? execution.runtime.select(principal, release) : imageOnly(principal),
  rollback: async (principal: Principal, input: z.infer<typeof contract.runtimeUpdate>) =>
    execution ? execution.runtime.select(principal, input) : imageOnly(principal),
});
