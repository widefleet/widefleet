import { z } from "zod";

export const gitCommit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);

export const gitBranch = z
  .string()
  .min(1)
  .max(200)
  .refine(
    (name) =>
      name !== "HEAD" &&
      !name.startsWith("-") &&
      Array.from(name).every(
        (character) => character.charCodeAt(0) > 32 && character.charCodeAt(0) !== 127,
      ) &&
      !/[~^:?*[\\]/.test(name) &&
      !name.includes("..") &&
      !name.includes("@{") &&
      !name.endsWith(".") &&
      name
        .split("/")
        .every((part) => part.length > 0 && !part.startsWith(".") && !part.endsWith(".lock")),
    "Use a valid Git branch name",
  );

export const sourceRevision = z.strictObject({
  commit: gitCommit,
  branch: gitBranch,
  directory: z
    .string()
    .min(1)
    .max(1024)
    .refine(
      (path) =>
        path === "." ||
        path
          .split("/")
          .every((part) => part !== "" && part !== "." && part !== ".." && !part.includes("\\")),
      "Use a repository-relative project directory",
    ),
});

export const sourceRepository = z.strictObject({
  url: z.url(),
  branch: gitBranch,
  commit: gitCommit.nullable(),
});

export const appSourceSummary = z.strictObject({
  supported: z.boolean(),
  branch: gitBranch.nullable(),
  deployed: sourceRevision.nullable(),
});

export const appSource = z.strictObject({
  supported: z.boolean(),
  available: z.boolean(),
  error: z.string().optional(),
  repository: sourceRepository.nullable(),
  deployed: sourceRevision.nullable(),
});

/**
 * Clients that can use an installation's own Git address send this header with
 * `installation` when they look up or prepare a repository. Others keep getting
 * the address of the Git backend.
 */
export const gitAddressHeader = "widefleet-git-address";

/**
 * The repository address a Git credential is for. A credential response carries
 * this address after it is checked; without the header it carries the backend's.
 */
export const gitUrlHeader = "widefleet-git-url";

export const sourceCredential = z.strictObject({
  url: z.url(),
  username: z.string().min(1),
  password: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

export const sourceDeployTarget = z.strictObject({
  supported: z.boolean(),
  branch: gitBranch,
  preview: z.boolean(),
});

export const sourcePreparation = z.strictObject({
  organizationId: z.string().min(1),
  repository: sourceRepository.nullable(),
  preview: z.boolean(),
});

export const previewNameFromBranch = async (branch: string) => {
  const hash = async (value: string) => {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));

    return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 8);
  };

  const normalized = branch
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean)
    .join("-")
    .toLowerCase();

  const name = normalized === branch ? branch : `${normalized || "branch"}-${await hash(branch)}`;

  return name.length <= 48 ? name : `${name.slice(0, 39).replace(/-+$/, "")}-${await hash(name)}`;
};
