import { get } from "node:https";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { installedAuth, docker } from "../installation/installed-auth.ts";
import { createCertificates } from "../installation/certificates.ts";
import {
  edgeInfrastructure,
  edgeRoutes,
  traefikConfiguration,
} from "../../tools/edge-configuration.ts";

describe.runIf(process.env["RUN_PACKAGED_EDGE_TESTS"] === "1")(
  "Traefik with the installed auth proxy",
  () => {
    it("protects app requests, strips forwarding headers, and preserves management cookies", async () => {
      const fixture = await installedAuth();
      const proxy = `${fixture.name}-traefik`;

      try {
        await fixture.start();
        await fixture.startProvider();
        await fixture.publish();
        await fixture.route([]);
        await docker(
          "exec",
          "-d",
          fixture.client,
          "node",
          "--input-type=module",
          "--eval",
          'import {createServer} from "node:http"; createServer((request,response)=>{response.setHeader("set-cookie","management-cookie=preserved");response.end(JSON.stringify({headers:request.headers}));}).listen(4183,"0.0.0.0");',
        );

        const certificates = await createCertificates(fixture.directory, [
          "*.notes.apps.example.test",
        ]);

        const configuration = edgeInfrastructure.parse({
          PLATFORM_URL: "https://portal.apps.example.test",
          APP_DOMAIN: "apps.example.test",
        });

        const routes = edgeRoutes(configuration);
        routes.http.services.apps.loadBalancer.servers = [{ url: `http://${fixture.name}:8082` }];
        routes.http.services.management.loadBalancer.servers = [
          { url: `http://${fixture.name}:4183` },
        ];

        await mkdir(join(fixture.directory, "routes"));
        await writeFile(join(fixture.directory, "routes/platform.yaml"), JSON.stringify(routes));
        // An upgrade can leave old per-app routers in the persistent volume.
        await writeFile(
          join(fixture.directory, "routes/platform-app-old.yaml"),
          JSON.stringify({
            http: {
              routers: {
                old: { rule: "Host(`notes.apps.example.test`)", service: "noop@internal", tls: {} },
              },
            },
          }),
        );
        await docker(
          "run",
          "-d",
          "--name",
          proxy,
          "--network=internal-app-platform-test_default",
          "--publish",
          "127.0.0.1::8443",
          "--volume",
          `${fixture.directory}/routes:/config/routes:ro`,
          "--volume",
          `${certificates.certificate}:/tls/fullchain.pem:ro`,
          "--volume",
          `${certificates.key}:/tls/privkey.pem:ro`,
          "traefik:v3.7.13@sha256:24841fe2de7304c149343d877d2923b4c8800a38ba015dea9174c23b20e344a0",
          "--entrypoints.websecure.address=:8443",
          `--providers.file.filename=${traefikConfiguration(configuration).providers.file.filename}`,
          "--providers.file.watch=true",
        );

        const port = new URL(`https://${(await docker("port", proxy, "8443/tcp")).stdout.trim()}`)
          .port;

        const ca = await readFile(certificates.ca);

        const request = (
          hostname: string,
          headers: Record<string, string> = {},
          path = "/report",
        ) =>
          new Promise<{
            status: number;
            headers: import("node:http").IncomingHttpHeaders;
            body: string;
          }>((resolve, reject) => {
            const outgoing = get(
              {
                hostname: "127.0.0.1",
                port,
                servername: hostname,
                ca,
                path,
                headers: { ...headers, host: hostname },
              },
              (response) => {
                let body = "";
                response.setEncoding("utf8").on("data", (part: string) => {
                  body += part;
                });
                response.on("end", () =>
                  resolve({ status: response.statusCode ?? 0, headers: response.headers, body }),
                );
              },
            );

            outgoing.on("error", reject);
          });

        await vi.waitFor(
          async () => expect((await request("notes.apps.example.test")).status).toBe(401),
          { timeout: 10_000 },
        );

        expect((await request("missing.apps.example.test")).status).toBe(404);
        expect((await request("portal.apps.example.test", {}, "/oauth2/test")).status).toBe(200);
        await fixture.route([], 1, "review.notes.apps.example.test");
        expect((await request("review.notes.apps.example.test")).status).toBe(401);

        const discovery = await request(
          "mcp.apps.example.test",
          {},
          "/.well-known/oauth-authorization-server",
        );

        expect(discovery.status).toBe(200);
        expect(JSON.parse(discovery.body)).toMatchObject({
          issuer: "https://mcp.apps.example.test",
          authorization_endpoint: "https://mcp.apps.example.test/authorize",
          token_endpoint: "https://mcp.apps.example.test/oauth/token",
          registration_endpoint: "https://mcp.apps.example.test/oauth/register",
          scopes_supported: ["mcp:services"],
        });

        const metadata = await request(
          "mcp.apps.example.test",
          {},
          "/.well-known/oauth-protected-resource/mcp",
        );

        expect(metadata.status).toBe(200);
        expect(JSON.parse(metadata.body)).toMatchObject({
          resource: "https://mcp.apps.example.test/mcp",
          authorization_servers: ["https://mcp.apps.example.test"],
        });
        const challenge = await request("mcp.apps.example.test", {}, "/mcp");
        expect(challenge.status).toBe(401);
        expect(challenge.headers["www-authenticate"]).toContain(
          "https://mcp.apps.example.test/.well-known/oauth-protected-resource/mcp",
        );
        expect(challenge.headers.location).toBeUndefined();
        expect((await request("auth.apps.example.test", {}, "/mcp")).status).toBe(404);

        const anonymous = await request("notes.apps.example.test", {
          accept: "text/html",
          "x-auth-request-user": "forged",
        });

        expect(anonymous.status).toBe(302);
        expect(anonymous.headers.location).toBe(
          `https://auth.apps.example.test/oauth2/${fixture.configuration.organizationId}/start?rd=https%3A%2F%2Fnotes.apps.example.test%2Freport`,
        );
        const login = await fixture.login();

        const authenticated = await request("notes.apps.example.test", {
          cookie: login.cookie,
          "x-forwarded-host": "attacker.example.test",
          "x-forwarded-proto": "http",
          "x-auth-request-user": "forged",
          authorization: "Bearer must-not-leak",
        });

        expect(authenticated.status).toBe(200);

        const echoed = z
          .object({ headers: z.record(z.string(), z.string()) })
          .parse(JSON.parse(authenticated.body));

        expect(echoed.headers["x-auth-request-user"]).toBe("rotation-user");
        expect(echoed.headers).not.toHaveProperty("x-forwarded-host");
        expect(echoed.headers).not.toHaveProperty("x-forwarded-proto");
        expect(echoed.headers).not.toHaveProperty("cookie");
        expect(echoed.headers).not.toHaveProperty("authorization");
        expect(authenticated.headers["set-cookie"]).toEqual([
          "app-cookie=oauth; Path=/; Secure; HttpOnly",
        ]);
        await fixture.route(["administrators"], 2);
        expect(
          (
            await request("notes.apps.example.test", {
              cookie: login.cookie,
              "x-auth-request-groups": "administrators",
            })
          ).status,
        ).toBe(403);

        const management = await request("portal.apps.example.test", {
          cookie: "management=preserved",
        });

        expect(management.status).toBe(200);
        expect(JSON.parse(management.body)).toMatchObject({
          headers: { cookie: "management=preserved" },
        });
        expect(management.headers["set-cookie"]).toEqual(["management-cookie=preserved"]);
        const token = (await readFile(join(fixture.directory, "control-token"), "utf8")).trim();

        for (const hostname of [
          "auth.apps.example.test",
          "mcp.apps.example.test",
          "notes.apps.example.test",
        ]) {
          for (const path of [
            `/.well-known/widefleet/auth/organizations/${fixture.configuration.organizationId}/configuration`,
            "/.well-known/widefleet/runtime",
            "/.well-known/widefleet/ready",
            "/.well-known/widefleet/workflows",
          ]) {
            for (const authorization of ["", `Bearer ${token}`])
              expect(
                (await request(hostname, { authorization, cookie: login.cookie }, path)).status,
              ).toBe(404);
          }

          for (const candidate of ["", "forged/version"])
            expect(
              (
                await request(hostname, {
                  authorization: `Bearer ${token}`,
                  cookie: login.cookie,
                  "x-widefleet-candidate": candidate,
                })
              ).status,
            ).toBe(404);
        }

        // The public routing restriction must not disable the private API.
        expect((await fixture.inspect()).status.state).toBe("active");
      } finally {
        await docker("rm", "--force", proxy).catch(() => undefined);
        await fixture.dispose();
      }
    }, 90_000);
  },
);
