import { userConnectionControlPath, userConnectionInvocation } from "@platform/contracts";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { AuthConfiguration } from "@platform/auth-proxy";
import { authControlPath } from "@platform/auth-proxy/publication";
import {
  manageAuthConfiguration,
  readAuthConfiguration,
  type AuthEnvironment,
} from "@platform/auth-proxy/worker";
import {
  decodeMcpLogin,
  mcpLoginKey,
  type mcpLoginConfiguration,
} from "@platform/auth-proxy/mcp-login";
import { signMcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { signMcpManagement } from "@platform/auth-proxy/mcp-management";

// The auth proxy's control API, served by its real handler over an in-memory KV.
// The server around it adds what tests need: outages, the published state to
// read, and the app loader's user-connection path.
export const createAuthControl = async (directory: string) => {
  const key = "local-auth-control-key-never-deploy";
  const values = new Map<string, string>();

  const kv = {
    get: async (name: string) => values.get(name) ?? null,
    put: async (name: string, value: string) => {
      values.set(name, value);
    },
    delete: async (name: string) => {
      values.delete(name);
    },
  };

  const environment: AuthEnvironment = {
    // SAFETY: The control API reads, writes and deletes single keys only.
    AUTH_CONFIG: kv as never,
    // SAFETY: The control API never reads pictures.
    USER_PICTURES: kv as never,
    WIDEFLEET_CONTROL_TOKEN: key,
  };

  const configurations = new Map<string, { configuration: AuthConfiguration; revision: string }>();
  let mcpLogin: z.infer<typeof mcpLoginConfiguration> | null = null;
  let available = true;
  let publications = 0;

  let connection:
    | ((input: z.infer<typeof userConnectionInvocation>) => Response | Promise<Response>)
    | undefined;

  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "control-token"), key, { mode: 0o600 });

  const handle = async (
    request: import("node:http").IncomingMessage,
    response: import("node:http").ServerResponse,
  ) => {
    if (request.headers.authorization !== `Bearer ${key}`) {
      response.writeHead(403).end();

      return;
    }

    if (!available) {
      response.writeHead(503).end();

      return;
    }

    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));
    const body = Buffer.concat(chunks).toString();

    if (request.url === userConnectionControlPath && request.method === "POST" && connection) {
      const result = await connection(userConnectionInvocation.parse(JSON.parse(body)));

      response.setHeader("content-type", "application/json");
      response.writeHead(result.status).end(await result.text());

      return;
    }

    // The runtime keeps MCP grants; nobody has connected an assistant here.
    if (request.url?.startsWith(`${authControlPath}/mcp/connections`)) {
      response.setHeader("content-type", "application/json");
      response
        .writeHead(200)
        .end(
          JSON.stringify(
            request.url.endsWith("/disconnect") ? { disconnected: false } : { connections: [] },
          ),
        );

      return;
    }

    if (!request.url?.startsWith(`${authControlPath}/`)) {
      response.writeHead(404).end();

      return;
    }

    const result = await manageAuthConfiguration(
      new Request(new URL(request.url, "http://auth.localhost"), {
        method: request.method ?? "GET",
        body: request.method === "GET" || request.method === "HEAD" ? null : body,
      }),
      environment,
    );

    const organizationId = request.url.match(
      new RegExp(`^${authControlPath}/organizations/([a-zA-Z0-9_-]+)/configuration$`),
    )?.[1];

    if (organizationId && result.ok && request.method !== "GET") {
      const current = await readAuthConfiguration(environment, organizationId);

      if (current) configurations.set(organizationId, current);
      else configurations.delete(organizationId);

      if (request.method === "PUT") publications++;
    }

    if (request.url === `${authControlPath}/mcp/login` && result.ok) {
      const stored = values.get(mcpLoginKey);
      mcpLogin = stored ? await decodeMcpLogin(key, stored) : null;
    }

    result.headers.forEach((value, name) => response.setHeader(name, value));
    response.writeHead(result.status).end(Buffer.from(await result.arrayBuffer()));
  };

  const server = createServer((request, response) => {
    void handle(request, response).catch(() => response.writeHead(500).end());
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = z.object({ port: z.number() }).parse(server.address());

  return {
    url: `http://127.0.0.1:${address.port}`,
    read: (organizationId = "widefleet") => ({
      configuration: configurations.get(organizationId)?.configuration ?? null,
      revision: configurations.get(organizationId)?.revision ?? "",
      publications,
      mcpLogin,
    }),
    userConnection: (handler: typeof connection) => {
      connection = handler;
    },
    available: (value: boolean) => {
      available = value;
    },
    clearMcp: () => {
      values.delete(mcpLoginKey);
      mcpLogin = null;
    },
    // Stands in for the MCP server's cli_login tool, which signs with the same edge key.
    signCliLogin: (login: Parameters<typeof signMcpCliLogin>[1]) => signMcpCliLogin(key, login),
    signManagement: (
      caller: Parameters<typeof signMcpManagement>[1],
      authorizedUntil = Date.now() + 300_000,
      answered: string | null = null,
    ) => signMcpManagement(key, caller, authorizedUntil, answered),
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};
