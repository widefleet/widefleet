import { describe, expect, it } from "vitest";
import {
  edgeInfrastructure,
  edgeRoutes,
  traefikConfiguration,
} from "../../tools/edge-configuration.ts";

const settings = {
  PLATFORM_URL: "https://platform.example.test",
  APP_DOMAIN: "apps.example.test",
  ENTRA_TENANT_ID: "00000000-0000-4000-8000-000000000001",
  APP_ENTRA_CLIENT_ID: "00000000-0000-4000-8000-000000000002",
};

describe("installation TLS configuration", () => {
  it("keeps provided certificates and does not enable an ACME resolver by default", () => {
    const configuration = edgeInfrastructure.parse(settings);
    expect(traefikConfiguration(configuration)).not.toHaveProperty("certificatesResolvers");
    expect(edgeRoutes(configuration).tls.certificates).toEqual([
      { certFile: "/tls/fullchain.pem", keyFile: "/tls/privkey.pem" },
    ]);
  });

  it.each(["production", "staging"])(
    "requests management and app wildcard together in %s",
    (stage) => {
      const configuration = edgeInfrastructure.parse({
        ...settings,
        TLS_MODE: "cloudflare",
        ACME_EMAIL: "operator@example.test",
        ACME_ENVIRONMENT: stage,
      });

      const proxySettings = traefikConfiguration(configuration);

      if (!("certificatesResolvers" in proxySettings)) throw new Error("Expected ACME resolver");
      const resolver = proxySettings.certificatesResolvers.letsencrypt.acme;
      expect(resolver.storage).toBe(`/acme/${stage}.json`);
      expect(resolver.caServer).toBe(
        stage === "staging"
          ? "https://acme-staging-v02.api.letsencrypt.org/directory"
          : "https://acme-v02.api.letsencrypt.org/directory",
      );
      expect(resolver.dnsChallenge.provider).toBe("cloudflare");
      const routes = edgeRoutes(configuration);
      expect(routes.tls.certificates).toEqual([]);
      expect(routes.http.routers.management.tls).toEqual({
        certResolver: "letsencrypt",
        domains: [{ main: "platform.example.test", sans: ["*.apps.example.test"] }],
      });
      expect(routes.http.routers.apps.tls).toEqual({});
    },
  );

  it("rejects missing ACME details, unknown modes and reserved service hosts", () => {
    expect(() => edgeInfrastructure.parse({ ...settings, TLS_MODE: "cloudflare" })).toThrow();
    expect(() => edgeInfrastructure.parse({ ...settings, TLS_MODE: "unknown" })).toThrow();
    expect(() => edgeInfrastructure.parse({ ...settings, ACME_ENVIRONMENT: "unknown" })).toThrow();

    for (const name of ["auth", "mcp"])
      expect(() =>
        edgeRoutes(
          edgeInfrastructure.parse({
            ...settings,
            PLATFORM_URL: `https://${name}.apps.example.test`,
          }),
        ),
      ).toThrow("sign-in or MCP");
  });

  it.each([
    ["apps.example.test", { main: "apps.example.test", sans: ["*.apps.example.test"] }],
    ["portal.apps.example.test", { main: "*.apps.example.test" }],
  ] as const)("requests only the necessary certificate names for %s", (host, certificate) => {
    const configuration = edgeInfrastructure.parse({
      ...settings,
      PLATFORM_URL: `https://${host}`,
      TLS_MODE: "cloudflare",
      ACME_EMAIL: "operator@example.test",
    });

    const { management, apps } = edgeRoutes(configuration).http.routers;
    expect(management.tls).toEqual({ certResolver: "letsencrypt", domains: [certificate] });
    expect(management.priority).toBeGreaterThan(apps.priority);
  });
});
