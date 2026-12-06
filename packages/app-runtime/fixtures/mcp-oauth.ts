import { base64url } from "jose";
import { z } from "zod";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { encodeMcpLogin, mcpLoginKey, mcpSlugKey } from "@platform/auth-proxy/mcp-login";
import { appAccessSnapshot } from "@platform/contracts";
import {
  mcpAuthorizationServer,
  mcpGrantOwner,
  readMcpOrganization,
  revokeMcpGrant,
} from "../src/mcp-oauth.ts";
import { mcpOAuthStorage } from "../src/mcp-grants.ts";
import { mcpLoginRequest } from "../src/mcp-login.ts";
import { refreshServiceIndex } from "../src/service-index.ts";
import type { ParentEnvironment } from "../src/types.ts";

// Test-only grant issuer. Production completes these grants after company sign-in.
export const mcpFixture = async (
  request: Request,
  environment: ParentEnvironment,
  context: ExecutionContext,
) => {
  const path = new URL(request.url).pathname;

  if (path === "/mcp-setup") {
    const input = z
      .object({ hostname: z.string(), appId: z.uuid(), access: appAccessSnapshot })
      .parse(await request.json());

    await environment.AUTH_CONFIG.put(
      `apps/${input.hostname}`,
      JSON.stringify({
        organizationId: "widefleet",
        appId: input.appId,
        access: input.access,
      }),
    );
    // The organization's publication indexes its slug for its own MCP address.
    await environment.AUTH_CONFIG.put(mcpSlugKey("widefleet"), "widefleet");
    // Publishers refresh the search index after changing access.
    await refreshServiceIndex(environment, "widefleet", input.hostname);

    return Response.json(true);
  }

  // Every organization publication names the control plane, here a fake one.
  if (path === "/platform-setup") {
    await environment.AUTH_CONFIG.put(
      mcpLoginKey,
      await encodeMcpLogin(environment.WIDEFLEET_CONTROL_TOKEN, {
        origin: mcpAuthorizationServer(environment).issuer,
        platformUrl: "https://platform.example.test",
      }),
    );

    return Response.json(true);
  }

  // A refresh that read the grant before a disconnect writes it and its new token afterwards.
  if (path === "/mcp-disconnect-during-refresh") {
    const input = z
      .object({ subject: z.string(), grantId: z.string() })
      .parse(await request.json());

    const storage = mcpOAuthStorage(environment);
    const owner = mcpGrantOwner("widefleet", input.subject);
    const tokens = await storage.list({ prefix: `token:${owner}:${input.grantId}:` });

    const records = await Promise.all(
      [`grant:${owner}:${input.grantId}`, ...tokens.keys.map((key) => key.name)].map(
        async (name) => [name, z.string().parse(await storage.get(name))] as const,
      ),
    );

    await revokeMcpGrant(environment, owner, input.grantId);

    for (const [name, value] of records) await storage.put(name, value);

    return Response.json(true);
  }

  if (!["/mcp-issue", "/mcp-sign-in"].includes(path)) return null;
  const { server, storage, oauth, issuer, resource } = mcpAuthorizationServer(environment);

  const configuration = await readMcpOrganization(environment, "widefleet");

  const client = await oauth.createClient({
    clientName: "Local test client",
    redirectUris: ["https://client.example.test/callback"],
    tokenEndpointAuthMethod: "none",
    grantTypes: ["authorization_code", "refresh_token"],
    responseTypes: ["code"],
  });

  const verifier = crypto.randomUUID() + crypto.randomUUID();

  const challenge = base64url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );

  const parameters = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUris[0] ?? "",
    response_type: "code",
    resource,
    scope: "mcp:services",
    code_challenge: challenge,
    code_challenge_method: "S256",
  });

  // Every organization publication includes this registration, so issued tokens imply it.
  await environment.AUTH_CONFIG.put(
    mcpLoginKey,
    await encodeMcpLogin(environment.WIDEFLEET_CONTROL_TOKEN, {
      origin: issuer,
      platformUrl: "https://platform.example.test",
    }),
  );

  if (path === "/mcp-sign-in") {
    return mcpLoginRequest(
      new Request(`${issuer}/authorize?${parameters.toString()}`),
      environment,
      context,
    );
  }

  const input = z
    .object({ subject: z.string(), groups: z.array(z.string()), resource: z.url().optional() })
    .parse(await request.json());

  // Tokens for an organization's own address name that resource instead.
  if (input.resource) parameters.set("resource", input.resource);

  const original = await oauth.parseAuthRequest(
    new Request(`${issuer}/authorize?${parameters.toString()}`),
  );

  const { redirectTo } = await oauth.completeAuthorization({
    request: original,
    userId: mcpGrantOwner("widefleet", input.subject),
    scope: ["mcp:services"],
    metadata: {},
    props: {
      organizationId: "widefleet",
      credential: {
        version: await sessionVersion(configuration),
        authorization: {
          subject: input.subject,
          expiresAt: Date.now() + 3600_000,
          identity: {
            id: input.subject,
            name: "Alice",
            email: "alice@example.test",
            groups: input.groups,
          },
        },
      },
    },
  });

  return server.fetch(
    new Request(`${issuer}/oauth/token`, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.clientId,
        redirect_uri: client.redirectUris[0] ?? "",
        code: new URL(redirectTo).searchParams.get("code") ?? "",
        code_verifier: verifier,
        resource: input.resource ?? resource,
      }),
    }),
    storage,
    context,
  );
};
