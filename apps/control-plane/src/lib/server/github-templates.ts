// Apps installed from their own GitHub repository. The publisher's release
// carries the finished build in one archive: the directory that
// `widefleet deploy --dry-run` writes. The app's source and description come
// from the commit the release names. The installation's GitHub token only reads
// metadata: contents are requested without it, so a repository the token can
// read but the public cannot is never installed.
import { buildSourcePath } from "@platform/contracts/builds";
import { Result } from "better-result";
import { z } from "zod";
import type { Configuration } from "./config.ts";
import { InvalidOperation, StorageUnavailable } from "./errors.ts";
import type { GitFileMode } from "./git-push.ts";
import { readTarGz } from "./tar.ts";

const releaseArchive = "widefleet.tar.gz";

// For a repository's source and its build together, which the control plane
// holds with their upload in an isolate with 128 MB of memory.
const maxUnpackedBytes = 32 * 1024 * 1024;

const invalid = (message: string) => new InvalidOperation({ code: "BAD_REQUEST", message });

const missing = (message: string) => new InvalidOperation({ code: "NOT_FOUND", message });

const unavailable = (cause: unknown) =>
  new StorageUnavailable({ message: "GitHub is unavailable. Try again later.", cause });

export const githubHeaders = (configuration: Pick<Configuration, "GITHUB_TOKEN">) => {
  const headers = new Headers({ accept: "application/vnd.github+json", "user-agent": "Widefleet" });

  if (configuration.GITHUB_TOKEN)
    headers.set("authorization", `Bearer ${configuration.GITHUB_TOKEN}`);

  return headers;
};

const repositoryDetails = z.object({ full_name: z.string(), private: z.boolean() });

const releaseDetails = z.object({
  tag_name: z.string(),
  assets: z.array(z.object({ name: z.string(), browser_download_url: z.url() })),
});

/** The latest release of a public repository whose app can be installed. */
export const latestRelease = (
  configuration: Pick<Configuration, "GITHUB_TOKEN">,
  templateId: string,
) =>
  Result.gen(async function* () {
    const requested = templateId.replace(/^github\//, "");

    // What GitHub's API answers, or null where it has nothing.
    const read = <T>(path: string, schema: z.ZodType<T>) =>
      Result.tryPromise({
        try: async () => {
          const response = await fetch(`https://api.github.com/repos/${path}`, {
            headers: githubHeaders(configuration),
            signal: AbortSignal.timeout(10_000),
          });

          if (response.ok) return schema.parse(await response.json());
          await response.body?.cancel();

          if (response.status === 404) return null;

          throw new Error(`GitHub returned HTTP ${response.status}`);
        },
        catch: unavailable,
      });

    const details = yield* Result.await(read(requested, repositoryDetails));

    if (!details || details.private)
      return yield* missing(`GitHub has no public repository ${requested}`);

    // GitHub's spelling, so every install of a repository records the same name.
    const repository = details.full_name;
    const release = yield* Result.await(read(`${repository}/releases/latest`, releaseDetails));

    if (!release) return yield* missing(`${repository} has no release to install`);
    const tag = encodeURIComponent(release.tag_name);
    const archive = release.assets.find((asset) => asset.name === releaseArchive);

    if (!archive)
      return yield* missing(
        `The latest release of ${repository} has no ${releaseArchive} to install`,
      );

    const commit = yield* Result.await(
      read(`${repository}/commits/tags/${tag}`, z.object({ sha: z.string() })),
    );

    if (!commit) return yield* missing(`${repository} has no commit for ${release.tag_name}`);

    return Result.ok({
      id: `github/${repository}`,
      repository,
      commit: commit.sha,
      archive: archive.browser_download_url,
      /** The page that shows the released source. */
      page: `https://github.com/${repository}/tree/${tag}`,
      /** Where GitHub serves the released files. */
      files: `https://raw.githubusercontent.com/${repository}/${commit.sha}`,
    });
  });

const download = (url: string, name: string, limit: number) =>
  Result.gen(async function* () {
    const response = yield* Result.await(
      Result.tryPromise({
        try: async () => {
          const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });

          if (response.ok) return response;
          await response.body?.cancel();

          throw new Error(`GitHub returned HTTP ${response.status}`);
        },
        catch: unavailable,
      }),
    );

    const archive = yield* Result.await(readTarGz(response, limit, name));

    const unsupported = archive.entries.find(
      (entry) => entry.type === "other" || !buildSourcePath.safeParse(entry.path).success,
    );

    if (unsupported)
      return yield* invalid(`${name} contains ${unsupported.path}, which cannot be installed`);

    return Result.ok(archive);
  });

/** The source of a repository's latest release and the finished build it carries. */
export const repositorySources = (
  configuration: Pick<Configuration, "GITHUB_TOKEN">,
  templateId: string,
) =>
  Result.gen(async function* () {
    const release = yield* Result.await(latestRelease(configuration, templateId));

    const source = yield* Result.await(
      download(
        `https://github.com/${release.repository}/archive/${release.commit}.tar.gz`,
        `The source of ${release.repository}`,
        maxUnpackedBytes,
      ),
    );

    const build = yield* Result.await(
      download(release.archive, releaseArchive, maxUnpackedBytes - source.size),
    );

    // GitHub puts a repository's files in one directory, named after the commit.
    const files = source.entries.map((entry) => ({
      ...entry,
      path: entry.path.slice(entry.path.indexOf("/") + 1),
    }));

    return Result.ok({
      id: release.id,
      origin: `https://github.com/${release.repository}`,
      commit: release.commit,
      files: Object.fromEntries(files.map(({ path, bytes }) => [path, bytes])),
      modes: new Map<string, GitFileMode>(
        files.map(({ path, type, executable }) => [
          path,
          type === "link" ? "120000" : executable ? "100755" : "100644",
        ]),
      ),
      build: Object.fromEntries(build.entries.map(({ path, bytes }) => [path, bytes])),
    });
  });
