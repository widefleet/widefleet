import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Result } from "better-result";
import { eq, sql } from "drizzle-orm";
import { runtimeRelease } from "@platform/contracts";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { createTestEnvironment } from "../environment.ts";
import { initializeCloudflareRuntime } from "../../src/lib/server/organization-runtime.ts";
import { createCloudflareProvisioner } from "../../src/lib/server/cloudflare-provisioning.ts";
import {
  cloudflareRuntimeBindings,
  organizationRuntimes,
  runtimeReleases,
} from "../../src/lib/server/schema.ts";
import { CloudflareBindingUpdatePending } from "../../src/lib/server/cloudflare-binding-updates.ts";
import {
  deployHostedRuntime,
  requireHostTransfer,
  waitForRuntime,
} from "../../tools/hosted-runtime.ts";
import { hostedConfigurations, hostedInstallation } from "../../tools/hosted-configuration.ts";
import { checkHostedJurisdiction, provisionHostedResources } from "../../tools/hosted-resources.ts";

const installation = hostedInstallation.parse({
  name: "fixture",
  platformUrl: "https://platform.example.test",
  appDomain: "apps.example.test",
  appZone: "example.test",
  hyperdriveId: "2".repeat(32),
  storageLocation: "weur",
});

const ids = { account: "0".repeat(32), auth: "1".repeat(32), pictures: "2".repeat(32) };

const configuration = {
  accountId: ids.account,
  token: "fixture",
  runtimeName: "fixture-app-runtime",
};

describe("Hosted resource provisioning", () => {
  it("deploys the app builder once per build phase, reachable only through service bindings", async () => {
    const configs = await hostedConfigurations(installation, ids);

    for (const [config, name] of [
      [configs.builder, "fixture-app-builder"],
      [configs.documenter, "fixture-app-documenter"],
    ] as const) {
      expect(config).toMatchObject({
        name,
        account_id: ids.account,
        no_bundle: true,
        workers_dev: false,
        preview_urls: false,
        rules: [{ type: "CompiledWasm", globs: ["**/*.wasm"] }],
      });
      expect(config.main).toMatch(/packages\/app-builder\/dist\/builder\.js$/);
      expect(config.base_dir).toMatch(/packages\/app-builder\/dist$/);
      expect(config).not.toHaveProperty("routes");
    }
  });

  it("deploys the app CI with its build image, reachable only through a service binding", async () => {
    const configs = await hostedConfigurations(installation, ids);

    expect(configs.ci).toMatchObject({
      name: "fixture-app-ci",
      account_id: ids.account,
      workers_dev: false,
      preview_urls: false,
    });
    expect(configs.ci.main).toMatch(/packages\/app-ci\/src\/worker\.ts$/);
    expect(configs.ci.containers?.[0]?.images["build"]?.dockerfile).toMatch(
      /^\/.*packages\/app-ci\/Dockerfile$/,
    );
    expect(configs.ci).not.toHaveProperty("routes");
    expect(configs.controlPlane.workflows).toContainEqual({
      binding: "BUILDS",
      name: "fixture-builds",
      class_name: "BuildWorkflow",
    });
  });

  it("configures the workload issuer on the runtime without adding a control-plane schedule", async () => {
    const configs = await hostedConfigurations(installation, ids, "email", {
      vars: { WIDEFLEET_WORKLOAD_ISSUER: "https://stale.example.test/workload" },
    });

    expect(configs.runtime.vars["WIDEFLEET_WORKLOAD_ISSUER"]).toBe(
      "https://auth.apps.example.test/workload",
    );
    expect(configs.controlPlane.vars).not.toHaveProperty("WIDEFLEET_WORKLOAD_ISSUER");
    expect(configs.controlPlane).not.toHaveProperty("triggers");
  });

  it("validates and applies execution profiles only to the parent runtime", async () => {
    const executionLimits = {
      http: { cpuMs: 100, subRequests: 50 },
      service: { cpuMs: 250, subRequests: 50 },
      cron: { cpuMs: 1000, subRequests: 200 },
      workflow: { cpuMs: 5000, subRequests: 500 },
      readiness: { cpuMs: 100, subRequests: 10 },
    };

    const configured = hostedInstallation.parse({ ...installation, executionLimits });

    const configs = await hostedConfigurations(configured, ids, "email", {
      vars: { OBSERVER_LABEL: "fixture", WIDEFLEET_EXECUTION_LIMITS: "stale-policy" },
    });

    expect(configs.runtime.vars["WIDEFLEET_EXECUTION_LIMITS"]).toBe(
      JSON.stringify(executionLimits),
    );
    expect(configs.runtime.vars["OBSERVER_LABEL"]).toBe("fixture");
    expect(configs.controlPlane.vars).not.toHaveProperty("WIDEFLEET_EXECUTION_LIMITS");
    expect(configs.initialize.vars).not.toHaveProperty("WIDEFLEET_EXECUTION_LIMITS");
    expect((await hostedConfigurations(installation, ids)).runtime.vars).not.toHaveProperty(
      "WIDEFLEET_EXECUTION_LIMITS",
    );
    expect(() => hostedInstallation.parse({ ...installation, executionLimits: {} })).toThrow();
  });

  it("routes further MCP hostnames to the runtime as organization addresses", async () => {
    const mcpHostnames = { "acme-mcp.example.org": "acme" };
    const configured = hostedInstallation.parse({ ...installation, mcpHostnames });
    const configs = await hostedConfigurations(configured, ids);

    expect(configs.runtime.routes).toEqual([
      { pattern: "*.apps.example.test/*", zone_name: "example.test" },
      { pattern: "acme-mcp.example.org", custom_domain: true },
    ]);
    expect(configs.runtime.vars["WIDEFLEET_MCP_HOSTNAMES"]).toBe(JSON.stringify(mcpHostnames));
    expect(configs.controlPlane.vars).not.toHaveProperty("WIDEFLEET_MCP_HOSTNAMES");
    expect((await hostedConfigurations(installation, ids)).runtime.vars).not.toHaveProperty(
      "WIDEFLEET_MCP_HOSTNAMES",
    );
    expect(() =>
      hostedInstallation.parse({
        ...installation,
        mcpHostnames: { "acme-mcp.example.org": "Acme" },
      }),
    ).toThrow();

    // The app domain's hostnames belong to apps; hosts are matched in lowercase.
    for (const hostname of [
      "mcp.apps.example.test",
      "team.apps.example.test",
      "Acme-MCP.example.org",
    ])
      expect(() =>
        hostedInstallation.parse({ ...installation, mcpHostnames: { [hostname]: "acme" } }),
      ).toThrow();
  });

  it("configures Queue deployment admission without removing existing runtime bindings", async () => {
    expect(installation.queues).toBe(true);

    for (const queues of [true, false]) {
      const configs = await hostedConfigurations({ ...installation, queues }, ids);
      expect(configs.controlPlane.vars.WIDEFLEET_QUEUES).toBe(String(queues));
      expect(configs.runtime.unsafe.metadata.keep_bindings).toContain("queue");
      expect(configs.runtime).not.toHaveProperty("queues");
    }
  });

  it("shares the configuration namespace and gives app sign-in its picture namespace", async () => {
    const configs = await hostedConfigurations(installation, ids);
    expect(configs.controlPlane.kv_namespaces).toEqual([{ binding: "AUTH_CONFIG", id: ids.auth }]);
    expect(configs.runtime.kv_namespaces).toEqual([
      { binding: "AUTH_CONFIG", id: ids.auth },
      { binding: "USER_PICTURES", id: ids.pictures },
    ]);
  });
  it("defaults to email and preserves explicit sign-in delivery in the deployed Worker", async () => {
    expect(
      (await hostedConfigurations(installation, ids)).controlPlane.vars.LOGIN_CODE_DELIVERY,
    ).toBe("email");

    for (const delivery of ["email", "console"] as const) {
      const configs = await hostedConfigurations(installation, ids, delivery);
      expect(configs.controlPlane.vars.LOGIN_CODE_DELIVERY).toBe(delivery);
    }
  });

  it("keeps authentication rate policies with stable, installation-specific namespaces", async () => {
    const first = (await hostedConfigurations(installation, ids)).controlPlane.ratelimits;
    const again = (await hostedConfigurations(installation, ids)).controlPlane.ratelimits;

    const other = (await hostedConfigurations({ ...installation, name: "other" }, ids)).controlPlane
      .ratelimits;

    expect(first).toEqual(again);
    expect(first?.length).toBeGreaterThan(0);
    expect(new Set(first?.map((binding) => binding.namespace_id)).size).toBe(first?.length);

    for (const binding of first ?? []) {
      expect(binding.name).toBe(`AUTH_RATE_LIMIT_${binding.simple.limit}_${binding.simple.period}`);
      expect(binding.namespace_id).toMatch(/^[1-9][0-9]*$/);
      expect(other?.some((entry) => entry.namespace_id === binding.namespace_id)).toBe(false);
    }
  });

  it("reuses resources and preserves the existing Hyperdrive origin credentials", async () => {
    const created = new Set<string>();
    const writes: string[][] = [];

    const cloudflare = createCloudflareProvisioner(configuration, async (input, init) => {
      const request = new Request(input, init);
      const path = new URL(request.url).pathname;
      expect(request.method).toBe("GET");

      if (path.endsWith("/r2/buckets/fixture-artifacts-weur"))
        return created.has("r2")
          ? Response.json({ success: true, result: { name: "fixture-artifacts-weur" } })
          : new Response(null, { status: 404 });

      // Later pages are empty, which ends the SDK's pagination.
      if (path.endsWith("/storage/kv/namespaces"))
        return Response.json({
          success: true,
          result:
            new URL(request.url).searchParams.get("page") === "1"
              ? [
                  { id: ids.auth, title: "fixture-auth" },
                  { id: ids.pictures, title: "fixture-user-pictures" },
                ].filter((namespace) => created.has(namespace.title))
              : [],
        });

      throw new Error(`Unexpected request: ${path}`);
    });

    const wrangler = async (args: string[]) => {
      writes.push(args);
      created.add(args[0] === "kv" ? (args[3] ?? "") : (args[0] ?? ""));
    };

    expect(await provisionHostedResources(installation, cloudflare, wrangler)).toEqual({
      auth: ids.auth,
      pictures: ids.pictures,
    });
    expect(writes.map((args) => args.slice(0, 4))).toEqual([
      ["r2", "bucket", "create", "fixture-artifacts-weur"],
      ["kv", "namespace", "create", "fixture-auth"],
      ["kv", "namespace", "create", "fixture-user-pictures"],
      ["hyperdrive", "update", installation.hyperdriveId, "--caching-disabled"],
    ]);
    expect(writes[0]).toEqual([
      "r2",
      "bucket",
      "create",
      "fixture-artifacts-weur",
      "--location",
      "weur",
    ]);
    expect(writes[3]).toEqual([
      "hyperdrive",
      "update",
      installation.hyperdriveId,
      "--caching-disabled",
    ]);
    const settingsUpdate = writes[3];
    writes.length = 0;
    await provisionHostedResources(installation, cloudflare, wrangler);
    expect(writes).toEqual([settingsUpdate]);
  });

  it("does not interpret a provider failure as a missing resource", async () => {
    const cloudflare = createCloudflareProvisioner(
      configuration,
      async () => new Response(null, { status: 503 }),
    );

    let writes = 0;
    await expect(
      provisionHostedResources(installation, cloudflare, async () => {
        writes++;
      }),
    ).rejects.toThrow("HTTP 503");
    expect(writes).toBe(0);
  });

  it("creates the artifacts bucket in its location and updates only Hyperdrive caching through Wrangler", async () => {
    const buckets: unknown[] = [];
    const updates: unknown[] = [];

    const api = createServer((request, response) => {
      const handle = async () => {
        let body = "";

        for await (const chunk of request) body += String(chunk);
        response.setHeader("content-type", "application/json");

        if (request.method === "POST" && request.url === `/accounts/${ids.account}/r2/buckets`) {
          buckets.push(JSON.parse(body));
          response.end(JSON.stringify({ success: true, result: {} }));

          return;
        }

        if (
          request.method !== "PATCH" ||
          request.url !== `/accounts/${ids.account}/hyperdrive/configs/${installation.hyperdriveId}`
        )
          throw new Error(`Unexpected request: ${request.method} ${request.url}`);

        updates.push(JSON.parse(body));
        response.end(JSON.stringify({ success: true, result: { id: installation.hyperdriveId } }));
      };

      handle().catch(() => {
        response.statusCode = 500;
        response.end();
      });
    });

    const directory = await mkdtemp(join(tmpdir(), "widefleet-hosted-hyperdrive-"));

    try {
      api.listen(0, "127.0.0.1");
      await once(api, "listening");
      const port = z.object({ port: z.number() }).parse(api.address()).port;
      const path = join(directory, "account.json");
      await writeFile(path, JSON.stringify({ account_id: ids.account }));

      const cloudflare = createCloudflareProvisioner(configuration, async (input, init) => {
        const request = new Request(input, init);
        const pathname = new URL(request.url).pathname;
        expect(request.method).toBe("GET");

        if (pathname.endsWith("/r2/buckets/fixture-artifacts-weur"))
          return new Response(null, { status: 404 });

        if (pathname.endsWith("/storage/kv/namespaces"))
          return Response.json({
            success: true,
            result: [
              { id: ids.auth, title: "fixture-auth" },
              { id: ids.pictures, title: "fixture-user-pictures" },
            ],
          });

        throw new Error(`Unexpected request: ${pathname}`);
      });

      await provisionHostedResources(installation, cloudflare, async (args) => {
        await promisify(execFile)("pnpm", ["exec", "wrangler", ...args, "--config", path], {
          cwd: fileURLToPath(new URL("../../", import.meta.url)),
          env: {
            ...process.env,
            CI: "true",
            CLOUDFLARE_API_TOKEN: "synthetic-hyperdrive-token",
            CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}`,
            WRANGLER_SEND_METRICS: "false",
          },
          timeout: 15_000,
        });
      });

      expect(buckets).toEqual([{ name: "fixture-artifacts-weur", locationHint: "weur" }]);
      expect(updates).toEqual([{ caching: { disabled: true } }]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        api.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it("composes control-plane scheduling and bindings without losing installation variables", async () => {
    const configs = await hostedConfigurations(
      installation,
      ids,
      "email",
      {},
      {
        triggers: { crons: ["* * * * *"] },
        vpc_networks: [{ binding: "EXAMPLE", tunnel_id: "00000000-0000-4000-8000-000000000001" }],
        vars: { EXTENSION_LABEL: "fixture" },
      },
    );

    expect(configs.controlPlane).toMatchObject({
      triggers: { crons: ["* * * * *"] },
      vpc_networks: [{ binding: "EXAMPLE" }],
      hyperdrive: [{ binding: "HYPERDRIVE", id: installation.hyperdriveId }],
      r2_buckets: [{ binding: "ARTIFACTS" }],
      vars: {
        EXTENSION_LABEL: "fixture",
        PLATFORM_URL: installation.platformUrl,
        APP_DOMAIN: installation.appDomain,
        LOGIN_CODE_DELIVERY: "email",
      },
    });
    expect(configs.runtime).not.toHaveProperty("triggers");
    expect(configs.runtime.vars).not.toHaveProperty("EXTENSION_LABEL");
  });

  it("runs the control plane next to the configured database region", async () => {
    const placed = hostedInstallation.parse({
      ...installation,
      placementRegion: "aws:eu-central-1",
    });

    const configs = await hostedConfigurations(placed, ids);

    expect(configs.controlPlane.placement).toEqual({ region: "aws:eu-central-1" });
    expect(configs.runtime).not.toHaveProperty("placement");
    expect((await hostedConfigurations(installation, ids)).controlPlane).not.toHaveProperty(
      "placement",
    );
    expect(() =>
      hostedInstallation.parse({ ...installation, placementRegion: "frankfurt" }),
    ).toThrow();
  });

  it("keeps app artifacts in a bucket named after its configured location", async () => {
    const configs = await hostedConfigurations(installation, ids);
    const bucket = { bucket_name: "fixture-artifacts-weur" };

    expect(configs.runtime.r2_buckets).toEqual([{ binding: "WIDEFLEET_PACKAGES", ...bucket }]);
    expect(configs.controlPlane.r2_buckets).toEqual([{ binding: "ARTIFACTS", ...bucket }]);

    const { storageLocation: _, ...unplaced } = installation;
    expect(() => hostedInstallation.parse(unplaced)).toThrow();
    expect(() => hostedInstallation.parse({ ...installation, storageLocation: "eu" })).toThrow();
  });

  it("keeps an installation's data, Workflows and builds in its jurisdiction", async () => {
    const { storageLocation: _, ...unplaced } = installation;
    const restricted = hostedInstallation.parse({ ...unplaced, jurisdiction: "eu" });
    const configs = await hostedConfigurations(restricted, ids);
    const bucket = { bucket_name: "fixture-artifacts-eu", jurisdiction: "eu" };

    expect(configs.runtime.r2_buckets).toEqual([{ binding: "WIDEFLEET_PACKAGES", ...bucket }]);
    expect(configs.controlPlane.r2_buckets).toEqual([{ binding: "ARTIFACTS", ...bucket }]);

    for (const workflow of [...configs.runtime.workflows, ...configs.controlPlane.workflows])
      expect(workflow).toMatchObject({ jurisdiction: "eu" });
    expect(configs.runtime.vars).toMatchObject({ WIDEFLEET_JURISDICTION: "eu" });
    expect(configs.ci.vars).toEqual({ WIDEFLEET_JURISDICTION: "eu" });
    expect(configs.controlPlane.vars).toMatchObject({ CLOUDFLARE_JURISDICTION: "eu" });

    const unrestricted = await hostedConfigurations(installation, ids);

    for (const workflow of unrestricted.runtime.workflows)
      expect(workflow).not.toHaveProperty("jurisdiction");
    expect(unrestricted.runtime.vars).not.toHaveProperty("WIDEFLEET_JURISDICTION");
    expect(unrestricted.controlPlane.vars).not.toHaveProperty("CLOUDFLARE_JURISDICTION");

    // R2 places a bucket by a location hint or by a jurisdiction, not both.
    expect(() => hostedInstallation.parse({ ...installation, jurisdiction: "eu" })).toThrow();
    expect(() => hostedInstallation.parse({ ...unplaced, jurisdiction: "de" })).toThrow();
  });

  it("creates the installation's resources in its jurisdiction through Wrangler", async () => {
    const requests: { path: string; jurisdiction: unknown; body: unknown }[] = [];
    const { storageLocation: _, ...unplaced } = installation;
    const restricted = hostedInstallation.parse({ ...unplaced, jurisdiction: "eu" });

    const api = createServer((request, response) => {
      const handle = async () => {
        let body = "";

        for await (const chunk of request) body += String(chunk);
        response.setHeader("content-type", "application/json");
        requests.push({
          path: `${request.method} ${request.url?.split("?")[0]?.replace(`/accounts/${ids.account}`, "")}`,
          jurisdiction: request.headers["cf-r2-jurisdiction"],
          body: body && JSON.parse(body),
        });
        response.end(JSON.stringify({ success: true, result: { id: "3".repeat(32) } }));
      };

      handle().catch(() => {
        response.statusCode = 500;
        response.end();
      });
    });

    const namespaces = new Map<string, string>();
    const reads: (string | null)[] = [];
    const directory = await mkdtemp(join(tmpdir(), "widefleet-hosted-jurisdiction-"));

    try {
      api.listen(0, "127.0.0.1");
      await once(api, "listening");
      const port = z.object({ port: z.number() }).parse(api.address()).port;
      const path = join(directory, "account.json");
      await writeFile(path, JSON.stringify({ account_id: ids.account }));

      const cloudflare = createCloudflareProvisioner(
        { ...configuration, jurisdiction: "eu" },
        async (input, init) => {
          const request = new Request(input, init);
          const pathname = new URL(request.url).pathname;

          if (pathname.endsWith("/r2/buckets/fixture-artifacts-eu")) {
            reads.push(request.headers.get("cf-r2-jurisdiction"));

            return new Response(null, { status: 404 });
          }

          if (pathname.endsWith("/storage/kv/namespaces"))
            return Response.json({
              success: true,
              result:
                new URL(request.url).searchParams.get("page") === "1"
                  ? [...namespaces].map(([title, id]) => ({ title, id, jurisdiction: "eu" }))
                  : [],
            });

          throw new Error(`Unexpected request: ${pathname}`);
        },
      );

      await provisionHostedResources(restricted, cloudflare, async (args) => {
        await promisify(execFile)("pnpm", ["exec", "wrangler", ...args, "--config", path], {
          cwd: fileURLToPath(new URL("../../", import.meta.url)),
          env: {
            ...process.env,
            CI: "true",
            CLOUDFLARE_API_TOKEN: "synthetic-jurisdiction-token",
            CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${port}`,
            WRANGLER_SEND_METRICS: "false",
          },
          timeout: 15_000,
        });

        if (args[0] === "kv" && args[3])
          namespaces.set(args[3], `${namespaces.size + 4}`.repeat(32));
      });

      expect(reads).toEqual(["eu"]);
      expect(requests).toEqual([
        { path: "POST /r2/buckets", jurisdiction: "eu", body: { name: "fixture-artifacts-eu" } },
        {
          path: "POST /storage/kv/namespaces",
          jurisdiction: undefined,
          body: { title: "fixture-auth", jurisdiction: "eu" },
        },
        {
          path: "POST /storage/kv/namespaces",
          jurisdiction: undefined,
          body: { title: "fixture-user-pictures", jurisdiction: "eu" },
        },
        {
          path: `PATCH /hyperdrive/configs/${installation.hyperdriveId}`,
          jurisdiction: undefined,
          body: { caching: { disabled: true } },
        },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) =>
        api.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(directory, { recursive: true, force: true });
    }
  }, 60_000);

  it.each([
    { deployed: undefined, chosen: "eu", message: "not in a jurisdiction" },
    { deployed: "eu", chosen: undefined, message: "in the eu jurisdiction" },
  ])(
    "rejects a deployment outside the jurisdiction the installation already has ($chosen)",
    async ({ deployed, chosen, message }) => {
      const { storageLocation: _, ...unplaced } = installation;

      const existing = chosen
        ? hostedInstallation.parse({ ...unplaced, jurisdiction: chosen })
        : installation;

      const requests: string[] = [];

      const cloudflare = createCloudflareProvisioner(configuration, async (input, init) => {
        requests.push(
          `${new Request(input, init).method} ${new URL(new Request(input).url).pathname}`,
        );

        return Response.json({
          success: true,
          result: [
            { id: ids.auth, title: "fixture-auth", ...(deployed && { jurisdiction: deployed }) },
          ],
        });
      });

      await expect(checkHostedJurisdiction(existing, cloudflare)).rejects.toThrow(message);
      expect(requests).toEqual([`GET /client/v4/accounts/${ids.account}/storage/kv/namespaces`]);

      const matching = deployed
        ? hostedInstallation.parse({ ...unplaced, jurisdiction: deployed })
        : installation;

      await expect(checkHostedJurisdiction(matching, cloudflare)).resolves.toBeUndefined();
    },
  );

  it("bundles extra runtime variables while retaining event configuration, logging and app bindings", async () => {
    const configs = await hostedConfigurations(installation, ids, "email", {
      vars: { OBSERVER_LABEL: "installation-fixture" },
    });

    expect(configs.runtime.vars).toEqual({
      WIDEFLEET_CONFIGURATION: JSON.stringify({ source: "r2" }),
      WIDEFLEET_LOGS: "cloudflare",
      WIDEFLEET_MCP_ORIGIN: "https://mcp.apps.example.test",
      WIDEFLEET_WORKLOAD_ISSUER: "https://auth.apps.example.test/workload",
      OBSERVER_LABEL: "installation-fixture",
    });
    expect(configs.controlPlane.vars).not.toHaveProperty("OBSERVER_LABEL");
    const directory = await mkdtemp(join(tmpdir(), "widefleet-hosted-config-"));
    const cwd = fileURLToPath(new URL("../../", import.meta.url));

    try {
      const path = join(directory, "wrangler.json");
      await writeFile(path, JSON.stringify(configs.runtime));

      const output = await promisify(execFile)(
        "pnpm",
        [
          "exec",
          "wrangler",
          "deploy",
          "--config",
          path,
          "--dry-run",
          "--outdir",
          join(directory, "bundle"),
        ],
        {
          cwd,
          env: { ...process.env, CLOUDFLARE_API_TOKEN: "", WRANGLER_SEND_METRICS: "false" },
          maxBuffer: 1024 * 1024,
        },
      );

      expect(output.stdout).toContain("--dry-run: exiting now");
      expect(await readFile(join(directory, "bundle/loader.js"), "utf8")).toContain(
        "RuntimeManagement",
      );
      expect(configs.runtime.unsafe.metadata.keep_bindings).toEqual(
        expect.arrayContaining([
          "secret_text",
          "d1",
          "r2_bucket",
          "kv_namespace",
          "queue",
          "service",
        ]),
      );
      expect(configs.runtime).not.toHaveProperty("triggers");
      expect(configs.runtime).not.toHaveProperty("queues");
      expect(configs.controlPlane.services).toEqual([
        {
          binding: "APP_RUNTIME",
          service: configuration.runtimeName,
          entrypoint: "RuntimeManagement",
        },
        { binding: "APP_BUILDER", service: "fixture-app-builder" },
        { binding: "APP_DOCUMENTER", service: "fixture-app-documenter" },
        { binding: "APP_CI", service: "fixture-app-ci", entrypoint: "AppCi" },
      ]);
      expect(configs.controlPlane.vars["APP_RUNTIME_NAME"]).toBe(configuration.runtimeName);
      expect(configs.controlPlane.hyperdrive).toEqual([
        { binding: "HYPERDRIVE", id: installation.hyperdriveId },
      ]);
      expect(configs.controlPlane.vars).not.toHaveProperty("DATABASE_URL");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 30_000);

  it.runIf(process.env["RUN_CLOUDFLARE_TESTS"] === "1")(
    "bundles the control plane with email restricted to the configured sender",
    async () => {
      const configs = await hostedConfigurations(
        { ...installation, emailFrom: "notifications@notify.example.test" },
        ids,
      );

      const directory = await mkdtemp(join(tmpdir(), "widefleet-hosted-email-"));

      try {
        const path = join(directory, "wrangler.json");
        await writeFile(path, JSON.stringify(configs.controlPlane));

        const output = await promisify(execFile)(
          "pnpm",
          [
            "exec",
            "wrangler",
            "deploy",
            "--config",
            path,
            "--dry-run",
            "--outdir",
            join(directory, "bundle"),
          ],
          {
            cwd: fileURLToPath(new URL("../../", import.meta.url)),
            env: { ...process.env, CLOUDFLARE_API_TOKEN: "", WRANGLER_SEND_METRICS: "false" },
            maxBuffer: 1024 * 1024,
          },
        );

        expect(output.stdout).toContain("--dry-run: exiting now");
        expect(configs.controlPlane.send_email).toEqual([
          { name: "EMAIL", allowed_sender_addresses: ["notifications@notify.example.test"] },
        ]);
        expect(configs.initialize.send_email).toEqual([
          {
            name: "EMAIL",
            allowed_sender_addresses: ["notifications@notify.example.test"],
            remote: true,
          },
        ]);
        expect(configs.initialize.vars["EMAIL_FROM"]).toBe("notifications@notify.example.test");
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    30_000,
  );
});

describe("Hosted infrastructure deployment coordination", () => {
  it("waits until the deployed Runtime version answers", async () => {
    // An earlier version that answers in another shape counts as not active yet.
    const answers: (boolean | "unreadable")[] = [false, "unreadable", true];
    let reads = 0;

    await waitForRuntime(
      async () => {
        const answer = answers[reads++];

        if (answer === "unreadable") throw new Error("Unexpected runtime status");

        return answer ?? true;
      },
      { interval: 0 },
    );
    expect(reads).toBe(3);

    reads = 0;
    await expect(
      waitForRuntime(
        async () => {
          reads++;

          return false;
        },
        { attempts: 3, interval: 0 },
      ),
    ).rejects.toThrow("The requested Runtime version is not active");
    expect(reads).toBe(3);
  });

  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  const source = "export default { fetch() { return new Response('fixture'); } }";

  const release = runtimeRelease.parse({
    protocol: 3,
    auth: 1,
    workflows: 1,
    cloudflare: 2,
    celld: "0.6.3-widefleet.2",
    version: "99.0.0",
    main: "loader.js",
    modules: [
      { name: "loader.js", source, sha256: createHash("sha256").update(source).digest("hex") },
    ],
  });

  let marker: string | null = null;

  const cloudflare = createCloudflareProvisioner(configuration, async () =>
    Response.json({
      success: true,
      result: { bindings: [], annotations: marker ? { "workers/tag": marker } : {} },
    }),
  );

  const saved = new Map<string, Uint8Array>();

  const storage = {
    put: async (key: string, bytes: Uint8Array) => {
      saved.set(key, bytes);

      return Result.ok(undefined);
    },
  };

  beforeAll(async () => {
    environment = await createTestEnvironment();
    const initialized = await initializeCloudflareRuntime(environment.database.db);

    if (initialized.isErr()) throw initialized.error;
  });
  beforeEach(async () => {
    marker = null;
    saved.clear();
    await environment.database.db.delete(cloudflareRuntimeBindings);
    await environment.database.db.delete(runtimeReleases);
    await environment.database.db
      .update(organizationRuntimes)
      .set({ runtime: null, appliedRuntime: null, runtimeJobId: null });
  });
  afterAll(async () => {
    await environment.close();
  });

  it("only bootstraps the host transfer marker on an empty installation", async () => {
    const directory = await mkdtemp(join(tmpdir(), "hosts-"));
    const file = join(directory, "hosts-r2.json");
    const database = environment.database.db;

    const check = (wrangler: (args: string[]) => Promise<void>) =>
      requireHostTransfer(database, wrangler, "artifacts", "eu", file, release.version);

    try {
      await check(async (args) => {
        expect(args).toEqual([
          "r2",
          "object",
          "put",
          "artifacts/migrations/hosts-r2.json",
          "--file",
          file,
          "--jurisdiction",
          "eu",
          "--remote",
        ]);
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ runtime: release.version });
      });
      await rm(file);
      await database.update(organizationRuntimes).set({ appliedRuntime: { version: "98.0.0" } });
      await expect(
        check(async (args) => {
          expect(args[2]).toBe("get");
          throw new Error("Missing transfer marker");
        }),
      ).rejects.toThrow("Missing transfer marker");
      await expect(check(async () => writeFile(file, "{}"))).rejects.toThrow();
      await check(async (args) => {
        expect(args[2]).toBe("get");
        await writeFile(file, JSON.stringify({ runtime: "98.0.0" }));
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("blocks unconfirmed binding changes and accepts an observed confirmation", async () => {
    const id = crypto.randomUUID();
    await environment.database.db
      .insert(cloudflareRuntimeBindings)
      .values({ scope: cloudflare.scope, pending: { id } });
    let deployments = 0;

    const deploy = () =>
      deployHostedRuntime(
        environment.database.db,
        cloudflare,
        storage,
        release,
        async (confirmedBindingTag) => {
          expect(confirmedBindingTag).toBe(id);
          deployments++;
        },
      );

    await expect(deploy()).rejects.toBeInstanceOf(CloudflareBindingUpdatePending);
    expect(deployments).toBe(0);
    expect(saved.size).toBe(0);
    marker = id;
    await deploy();
    expect(deployments).toBe(1);
    const [state] = await environment.database.db.select().from(cloudflareRuntimeBindings);
    expect(state?.pending).toBeNull();
    const [execution] = await environment.database.db.select().from(organizationRuntimes);
    expect(execution?.appliedRuntime).toMatchObject({ version: release.version });
    expect(saved.size).toBe(1);
  });

  it("keeps the previous database state when deployment or verification fails", async () => {
    await expect(
      deployHostedRuntime(environment.database.db, cloudflare, storage, release, async () => {
        throw new Error("fixture deployment failed");
      }),
    ).rejects.toThrow("fixture deployment failed");
    const [execution] = await environment.database.db.select().from(organizationRuntimes);
    expect(execution?.runtime).toBeNull();
    expect(execution?.appliedRuntime).toBeNull();
    expect(await environment.database.db.select().from(runtimeReleases)).toHaveLength(0);
  });

  it("holds the existing binding lock until runtime deployment finishes", async () => {
    let start = () => {};

    let finish = () => {};

    const started = new Promise<void>((resolve) => {
      start = resolve;
    });

    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const deployment = deployHostedRuntime(
      environment.database.db,
      cloudflare,
      storage,
      release,
      async () => {
        start();
        await finished;
      },
    );

    await started;

    const update = environment.database.db.transaction(async (transaction) => {
      await transaction
        .insert(cloudflareRuntimeBindings)
        .values({ scope: cloudflare.scope })
        .onConflictDoNothing();
      await transaction
        .select()
        .from(cloudflareRuntimeBindings)
        .where(eq(cloudflareRuntimeBindings.scope, cloudflare.scope))
        .for("update");
    });

    try {
      await expect
        .poll(async () => {
          const result = await environment.database.db.execute(
            sql`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`,
          );

          return result.rows.length;
        })
        .toBeGreaterThan(0);
    } finally {
      finish();
      await Promise.all([deployment, update]);
    }
  });
});
