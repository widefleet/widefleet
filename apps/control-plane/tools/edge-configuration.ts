import { z } from "zod";

const hostname = z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/);

export const edgeInfrastructure = z
  .object({
    PLATFORM_URL: z.url().refine((value) => new URL(value).protocol === "https:"),
    APP_DOMAIN: hostname,
    TLS_MODE: z.enum(["provided", "cloudflare"]).default("provided"),
    ACME_EMAIL: z.email().optional(),
    ACME_ENVIRONMENT: z.enum(["staging", "production"]).default("production"),
  })
  .superRefine((configuration, context) => {
    if (configuration.TLS_MODE === "cloudflare" && configuration.ACME_EMAIL === undefined)
      context.addIssue({
        code: "custom",
        path: ["ACME_EMAIL"],
        message: "ACME_EMAIL is required for Cloudflare certificate issuance",
      });
  });

export const traefikConfiguration = (configuration: z.infer<typeof edgeInfrastructure>) => {
  const common = {
    entryPoints: {
      web: {
        address: ":8080",
        http: { redirections: { entryPoint: { to: ":443", scheme: "https" } } },
      },
      websecure: { address: ":8443" },
    },
    providers: { file: { filename: "/config/routes/platform.yaml", watch: true } },
  };

  if (configuration.TLS_MODE === "provided") return common;

  return {
    ...common,
    certificatesResolvers: {
      letsencrypt: {
        acme: {
          email: configuration.ACME_EMAIL,
          storage: `/acme/${configuration.ACME_ENVIRONMENT}.json`,
          caServer:
            configuration.ACME_ENVIRONMENT === "staging"
              ? "https://acme-staging-v02.api.letsencrypt.org/directory"
              : "https://acme-v02.api.letsencrypt.org/directory",
          dnsChallenge: { provider: "cloudflare" },
        },
      },
    },
  };
};

export const platformHostname = (
  configuration: Pick<z.infer<typeof edgeInfrastructure>, "PLATFORM_URL" | "APP_DOMAIN">,
) => {
  const platform = new URL(configuration.PLATFORM_URL);

  if (platform.origin !== configuration.PLATFORM_URL) {
    throw new Error("PLATFORM_URL must be an HTTPS origin without a trailing slash");
  }

  const domain = configuration.APP_DOMAIN;

  if (platform.hostname === `auth.${domain}` || platform.hostname === `mcp.${domain}`)
    throw new Error("PLATFORM_URL must not use the sign-in or MCP hostname");

  return platform.hostname;
};

export const edgeRoutes = (configuration: z.infer<typeof edgeInfrastructure>) => {
  const domain = configuration.APP_DOMAIN;
  const host = platformHostname(configuration);
  const wildcard = `*.${domain}`;
  const covered = host.split(".").slice(1).join(".") === domain;
  const domainPattern = domain.replaceAll(".", "\\.");

  return {
    tls: {
      certificates:
        configuration.TLS_MODE === "provided"
          ? [{ certFile: "/tls/fullchain.pem", keyFile: "/tls/privkey.pem" }]
          : [],
      options: { default: { minVersion: "VersionTLS12" } },
    },
    http: {
      routers: {
        management: {
          rule: `Host(\`${host}\`)`,
          entryPoints: ["websecure"],
          service: "management",
          priority: 2,
          tls:
            configuration.TLS_MODE === "cloudflare"
              ? {
                  certResolver: "letsencrypt",
                  domains: [covered ? { main: wildcard } : { main: host, sans: [wildcard] }],
                }
              : {},
        },
        apps: {
          // Existing previews can have a second label below APP_DOMAIN.
          rule: `HostRegexp(\`^[a-z0-9-]+\\.([a-z0-9-]+\\.)?${domainPattern}$\`)`,
          priority: 1,
          entryPoints: ["websecure"],
          service: "apps",
          tls: {},
        },
      },
      services: {
        management: { loadBalancer: { servers: [{ url: "http://control-plane:3000" }] } },
        apps: { loadBalancer: { servers: [{ url: "http://runtime:8082" }] } },
      },
    },
  };
};
