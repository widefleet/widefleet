import { userConnectionControlPath, userConnectionInvocation } from "@platform/contracts";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { authConfiguration, type AuthConfiguration } from "@platform/auth-proxy";
import { authControlPath, configurationRevision } from "@platform/auth-proxy/publication";
import { mcpLoginConfiguration } from "@platform/auth-proxy/mcp-login";
import { signMcpCliLogin, verifyMcpCliLogin } from "@platform/auth-proxy/mcp-cli-login";
import { signMcpManagement, verifyMcpManagement } from "@platform/auth-proxy/mcp-management";

// Settings/API/browser fixtures exercise HTTP publication. Packaged tests use the real worker.
export const createAuthControl = async (directory: string) => {
  const key = "local-auth-control-key-never-deploy";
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

    if (request.url === userConnectionControlPath && request.method === "POST" && connection) {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));

      const result = await connection(
        userConnectionInvocation.parse(JSON.parse(Buffer.concat(chunks).toString())),
      );

      response.setHeader("content-type", "application/json");
      response.writeHead(result.status).end(await result.text());

      return;
    }

    if (request.url === `${authControlPath}/mcp/login` && request.method === "PUT") {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));
      mcpLogin = mcpLoginConfiguration.parse(JSON.parse(Buffer.concat(chunks).toString()));
      response.writeHead(204).end();

      return;
    }

    if (request.url === `${authControlPath}/mcp/management` && request.method === "POST") {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));

      const { statement } = z
        .object({ statement: z.string() })
        .parse(JSON.parse(Buffer.concat(chunks).toString()));

      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ management: await verifyMcpManagement(key, statement) }));

      return;
    }

    if (request.url === `${authControlPath}/mcp/cli-login` && request.method === "POST") {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));

      const { code } = z
        .object({ code: z.string() })
        .parse(JSON.parse(Buffer.concat(chunks).toString()));

      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ login: await verifyMcpCliLogin(key, code) }));

      return;
    }

    const organizationId = request.url?.match(
      new RegExp(`^${authControlPath}/organizations/([a-zA-Z0-9_-]+)/configuration$`),
    )?.[1];

    if (!organizationId) {
      response.writeHead(404).end();

      return;
    }

    if (request.method === "PUT") {
      const chunks: Buffer[] = [];

      for await (const chunk of request) chunks.push(z.instanceof(Buffer).parse(chunk));
      const configuration = authConfiguration.parse(JSON.parse(Buffer.concat(chunks).toString()));
      const revision = await configurationRevision(configuration);
      configurations.set(organizationId, { configuration, revision });
      publications++;
      response.writeHead(204).end();
    } else if (request.method === "DELETE") {
      configurations.delete(organizationId);
      response.writeHead(204).end();
    } else {
      const { configuration, revision } = configurations.get(organizationId) ?? {
        configuration: null,
        revision: "",
      };

      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          revision,
          state: configuration ? "active" : "waiting",
          message: configuration
            ? "The sign-in configuration is published."
            : "Waiting for configuration",
        }),
      );
    }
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
