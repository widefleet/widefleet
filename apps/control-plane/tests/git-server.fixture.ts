// A Git smart HTTP server for tests: bare repositories served by
// `git http-backend`, with a source backend for them as hosted installations
// provide one. Write credentials push; read credentials only fetch.
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { SourceBackend } from "../src/lib/server/source-backend.ts";

const run = promisify(execFile);

export const git = async (...args: string[]) => (await run("git", args)).stdout.trim();

const tokens = { read: "synthetic-read-token", write: "synthetic-write-token" };

/**
 * With `origin`, repositories are named by URLs at that origin, such as an
 * HTTPS origin as hosted installations give; `forward` and `insteadOf` lead
 * requests for them to the server. With `open`, Git clients need no
 * credentials, as Git's URL rewriting does not carry them.
 */
export const createGitServer = async (options: { origin?: string; open?: boolean } = {}) => {
  const root = await mkdtemp(join(tmpdir(), "widefleet-git-"));

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");

    const password = Buffer.from(
      (request.headers.authorization ?? "").replace(/^Basic /, ""),
      "base64",
    )
      .toString()
      .split(":")[1];

    const writes =
      url.pathname.endsWith("/git-receive-pack") ||
      url.searchParams.get("service") === "git-receive-pack";

    if (!options.open && password !== tokens.write && (writes || password !== tokens.read)) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="git"' }).end();

      return;
    }

    const backend = spawn("git", ["http-backend"], {
      env: {
        ...process.env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: request.method ?? "GET",
        CONTENT_TYPE: request.headers["content-type"] ?? "",
        REMOTE_USER: "fixture",
        REMOTE_ADDR: "127.0.0.1",
      },
    });

    request.pipe(backend.stdin);
    const chunks: Buffer[] = [];
    backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    backend.on("close", () => {
      const output = Buffer.concat(chunks);
      const end = output.indexOf("\r\n\r\n");
      const headers = output.subarray(0, end).toString().split("\r\n");
      let status = 200;

      for (const header of headers) {
        const [name = "", ...value] = header.split(":");

        if (name.toLowerCase() === "status") status = Number.parseInt(value.join(":"), 10);
        else response.setHeader(name, value.join(":").trim());
      }

      response.writeHead(status).end(output.subarray(end + 4));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const local = `http://127.0.0.1:${z.object({ port: z.number() }).parse(server.address()).port}`;
  const origin = options.origin ?? local;
  const directory = (id: string) => join(root, `app-${id}.git`);
  const url = (id: string) => `${origin}/app-${id}.git`;

  const exists = async (id: string) =>
    stat(directory(id)).then(
      () => true,
      () => false,
    );

  const head = async (id: string, branch: string) =>
    git(
      "--git-dir",
      directory(id),
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${branch}`,
    ).catch(() => null);

  const source: SourceBackend = {
    repository: async (id) => ((await exists(id)) ? { url: url(id) } : null),
    create: async (id) => {
      await git("init", "--quiet", "--bare", "--initial-branch=main", directory(id));

      return { url: url(id) };
    },
    head,
    hasCommit: async (id, commit) =>
      git("--git-dir", directory(id), "cat-file", "-e", `${commit}^{commit}`).then(
        () => true,
        () => false,
      ),
    credential: async (id, scope) => ({
      url: url(id),
      username: "x",
      password: tokens[scope],
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    }),
    remove: async (id) => rm(directory(id), { recursive: true, force: true }),
  };

  return {
    source,
    directory,
    url,
    /** The URL with the write credential, for Git commands. */
    remote: (id: string) =>
      `${local.replace("http://", `http://x:${tokens.write}@`)}/app-${id}.git`,
    /** Git configuration that leads repository URLs to the server. */
    insteadOf: { key: `url.${local}/.insteadOf`, value: `${origin}/` },
    /** The server's response to a fetch of a repository URL, or null for other URLs. */
    forward: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);

      if (!request.url.startsWith(`${origin}/`)) return null;

      return fetch(`${local}${request.url.slice(origin.length)}`, {
        method: request.method,
        headers: request.headers,
        ...(request.body && { body: await request.arrayBuffer() }),
        redirect: "manual",
      });
    },
    close: async () => {
      await new Promise((resolve) => server.close(resolve));
      await rm(root, { recursive: true, force: true });
    },
  };
};
