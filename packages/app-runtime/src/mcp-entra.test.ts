import { authConfiguration } from "@platform/auth-proxy/configuration";
import { SignJWT, base64url, exportJWK, generateKeyPair, type CryptoKey, type JWK } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { entraClaims, isEntraToken } from "./mcp-entra.ts";

const tenantId = "00000000-0000-4000-8000-000000000001";

const clientId = "00000000-0000-4000-8000-000000000002";

const userId = "00000000-0000-4000-8000-000000000003";

const authority = "https://login.microsoftonline.com";

const configuration = authConfiguration.parse({
  organizationId: "widefleet",
  provider: { type: "entra", tenantId },
  clientId,
  clientSecret: "synthetic-client-secret",
  cookieSecret: base64url.encode(crypto.getRandomValues(new Uint8Array(32))),
  domain: "apps.example.test",
  redirectUrl: "https://auth.apps.example.test/oauth2/widefleet/callback",
});

describe("Entra tokens for MCP", () => {
  let signingKey: CryptoKey;
  let publicKey: JWK;
  let exchanges: URLSearchParams[];

  const entraToken = (audience = clientId) =>
    new SignJWT({ ver: "2.0", tid: tenantId, oid: userId, scp: "access_as_user" })
      .setProtectedHeader({ alg: "RS256", kid: "host-key" })
      .setIssuer(`${authority}/${tenantId}/v2.0`)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime("1h")
      .sign(signingKey);

  beforeAll(async () => {
    const keys = await generateKeyPair("RS256");

    signingKey = keys.privateKey;
    publicKey = { ...(await exportJWK(keys.publicKey)), kid: "host-key", alg: "RS256" };
  });

  beforeEach(() => {
    exchanges = [];

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);

      if (url.href === `${authority}/${tenantId}/discovery/v2.0/keys`)
        return Response.json({ keys: [publicKey] });

      if (url.href === `${authority}/${tenantId}/oauth2/v2.0/token`) {
        exchanges.push(new URLSearchParams(await request.text()));

        return Response.json({ access_token: "graph-access-token" });
      }

      if (url.pathname === "/v1.0/me")
        return Response.json({
          id: userId,
          displayName: "Copilot User",
          mail: "user@example.test",
        });

      if (url.pathname === "/v1.0/me/transitiveMemberOf")
        return Response.json({ value: [{ id: "00000000-0000-4000-8000-0000000000aa" }] });

      return new Response(null, { status: 404 });
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("signs in the company identity, with groups read on the person's behalf", async () => {
    const token = await entraToken();

    expect(await entraClaims(configuration, token)).toMatchObject({
      scope: "mcp:services",
      mcp: {
        organizationId: "widefleet",
        identity: {
          issuer: `${authority}/${tenantId}/v2.0`,
          subject: userId,
          name: "Copilot User",
          groups: ["00000000-0000-4000-8000-0000000000aa"],
        },
      },
    });

    expect(exchanges.map((body) => [body.get("assertion"), body.get("client_id")])).toEqual([
      [token, clientId],
    ]);
  });

  it("rejects tokens issued to another client", async () => {
    await expect(
      entraClaims(configuration, await entraToken(crypto.randomUUID())),
    ).rejects.toThrow();
    expect(exchanges).toEqual([]);
  });

  it("tells Entra tokens from Widefleet tokens", async () => {
    expect(isEntraToken(await entraToken())).toBe(true);
    expect(isEntraToken("user:grant:secret")).toBe(false);
  });
});
