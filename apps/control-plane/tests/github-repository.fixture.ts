import { execFile } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** The commit the synthetic repository's release names. */
export const releaseCommit = "89abcdef0123456789abcdef0123456789abcdef";

/** The repository's name as GitHub spells it. */
export const repositoryName = "Example-Org/Lunch.Orders";

const write = async (directory: string, files: Readonly<Record<string, string>>) => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), content);
  }
};

const temporary = async <T>(use: (directory: string) => Promise<T>) => {
  const directory = await mkdtemp(join(tmpdir(), "widefleet-repository-"));

  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};

/** A repository's source as GitHub archives it: with `git archive`, below one directory. */
export const sourceArchive = (
  files: Readonly<Record<string, string>>,
  options: { executable?: string; link?: string } = {},
) =>
  temporary(async (directory) => {
    const git = (...args: string[]) => run("git", ["-C", directory, ...args]);

    await git("init", "--quiet");
    await write(directory, files);

    if (options.executable) await chmod(join(directory, options.executable), 0o755);

    if (options.link) await symlink("template.md", join(directory, options.link));
    await git("add", "--all");
    await git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--no-verify",
      "--message",
      "Release",
    );
    await git(
      "archive",
      "--format=tar.gz",
      `--prefix=Lunch.Orders-${releaseCommit}/`,
      "--output=source.tar.gz",
      "HEAD",
    );

    return readFile(join(directory, "source.tar.gz"));
  });

/** A release file, as `tar` writes it on a publisher's machine. */
export const releaseArchive = (
  files: Readonly<Record<string, string>>,
  format: "gnu" | "pax" | "ustar" = "gnu",
) =>
  temporary(async (directory) => {
    await write(join(directory, "project"), files);
    await run("tar", [
      "--create",
      "--gzip",
      `--format=${format}`,
      `--file=${join(directory, "build.tar.gz")}`,
      `--directory=${join(directory, "project")}`,
      ".",
    ]);

    return readFile(join(directory, "build.tar.gz"));
  });

/** Answers the requests an install of the synthetic repository sends to GitHub. */
export const githubRepository =
  (options: {
    source: Uint8Array<ArrayBuffer>;
    files: Readonly<Record<string, string>>;
    build?: Uint8Array<ArrayBuffer>;
    private?: boolean;
    /** The repository's name before it was renamed, which GitHub still answers. */
    formerName?: string;
    released?: boolean;
    requests?: Request[];
  }) =>
  (request: Request) => {
    const url = new URL(request.url);

    if (!/(?:^|\.)(?:github|githubusercontent)\.com$/.test(url.hostname)) return null;
    options.requests?.push(request);
    const missing = () => Response.json({ message: "Not Found" }, { status: 404 });
    const archive = `https://github.com/${repositoryName}/releases/download/v1.2.0/widefleet.tar.gz`;

    if (url.href === archive && options.build) return new Response(options.build);

    if (url.href === `https://github.com/${repositoryName}/archive/${releaseCommit}.tar.gz`)
      return new Response(options.source);

    if (url.hostname === "raw.githubusercontent.com") {
      const prefix = `/${repositoryName}/${releaseCommit}/`;
      const file = options.files[url.pathname.slice(prefix.length)];

      return url.pathname.startsWith(prefix) && file !== undefined
        ? new Response(file)
        : new Response(null, { status: 404 });
    }

    const path = url.pathname.toLowerCase();
    const api = `/repos/${repositoryName.toLowerCase()}`;

    // GitHub answers whatever the spelling, with the repository's own.
    if (path === api || path === `/repos/${options.formerName}`)
      return Response.json({ full_name: repositoryName, private: options.private ?? false });

    if (path === `${api}/releases/latest` && options.released !== false)
      return Response.json({
        tag_name: "v1.2.0",
        assets: options.build
          ? [{ name: "widefleet.tar.gz", browser_download_url: archive }]
          : [{ name: "notes.txt", browser_download_url: `${archive}.txt` }],
      });

    if (path === `${api}/commits/tags/v1.2.0`) return Response.json({ sha: releaseCommit });

    return missing();
  };
