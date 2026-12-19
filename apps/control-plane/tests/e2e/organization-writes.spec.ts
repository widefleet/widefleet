import { expect, test, type Browser } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import {
  member,
  organization,
  session,
  team,
  teamMember,
} from "../../src/lib/server/auth-schema.ts";
import { apps, artifacts, deployments, organizationRuntimes } from "../../src/lib/server/schema.ts";
import { hashAsset } from "../../src/lib/server/asset-hash.ts";
import { appSecretContext, workerMetadata } from "@platform/contracts";
import { createSealing, parseKeyring, sealedForRecipient } from "@platform/contracts/keyring";
import { keySet, keyVersion } from "../keyring.fixture.ts";
import { seedDeployment } from "../cloudflare-deployment.fixture.ts";
import { storedAppSecrets } from "../../src/lib/server/app-secrets.ts";
import {
  S3Client,
  CreateBucketCommand,
  DeleteBucketCommand,
  ListObjectsV2Command,
  DeleteObjectsCommand,
  PutObjectCommand,
} from "@aws-sdk/client-s3";
import { createTestEnvironment } from "../environment.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

let server: ReturnType<typeof spawn>;

let logs = "";

let storage: S3Client;

test.setTimeout(60_000);

test.beforeAll(async () => {
  environment = await createTestEnvironment();
  environment.environment.S3_BUCKET = `test-${crypto.randomUUID()}`;
  storage = new S3Client({
    endpoint: "http://localhost:25400",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: {
      accessKeyId: environment.environment.S3_ACCESS_KEY_ID,
      secretAccessKey: environment.environment.S3_SECRET_ACCESS_KEY,
    },
  });
  await storage.send(new CreateBucketCommand({ Bucket: environment.environment.S3_BUCKET }));
  server = spawn(
    process.execPath,
    [
      fileURLToPath(new URL("../../node_modules/vite/bin/vite.js", import.meta.url)),
      "--config",
      "tests/fixtures/organization-vite.ts",
      "--host",
      "127.0.0.1",
      "--port",
      "25430",
      "--strictPort",
    ],
    {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      env: { ...process.env, ...environment.environment },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  server.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    logs += chunk;
  });
  server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    logs += chunk;
  });
  await expect
    .poll(
      async () => {
        if (server.exitCode !== null) throw new Error(logs);

        try {
          return (await fetch(`${environment.configuration.PLATFORM_URL}/healthz`)).ok;
        } catch {
          return false;
        }
      },
      { timeout: 30_000 },
    )
    .toBe(true);
});

test.afterAll(async () => {
  if (server?.exitCode === null) {
    const exited = once(server, "exit");
    const timeout = setTimeout(() => server.kill("SIGKILL"), 5000);
    server.kill("SIGTERM");
    await exited;
    clearTimeout(timeout);
  }

  if (storage) {
    const Bucket = environment.environment.S3_BUCKET;
    const contents = await storage.send(new ListObjectsV2Command({ Bucket }));

    if (contents.Contents?.length)
      await storage.send(
        new DeleteObjectsCommand({
          Bucket,
          Delete: { Objects: contents.Contents.map(({ Key }) => ({ Key: Key ?? "" })) },
        }),
      );
    await storage.send(new DeleteBucketCommand({ Bucket }));
    storage.destroy();
  }

  await environment?.close();
});

test.afterEach(async ({ browserName }, info) => {
  if (info.status !== info.expectedStatus)
    await info.attach(`${browserName}-server-log`, { body: logs, contentType: "text/plain" });
});

const organizationSession = async (browser: Browser) => {
  const person = environment.users.createUser({
    name: "Organization Switcher",
    email: `switcher-${crypto.randomUUID()}@example.test`,
  });

  await environment.users.saveUser(person);
  const alpha = crypto.randomUUID();
  const beta = crypto.randomUUID();

  for (const [id, name] of [
    [alpha, "Alpha"],
    [beta, "Beta"],
  ] as const) {
    await environment.database.db
      .insert(organization)
      .values({ id, name, slug: id, createdAt: new Date() });
    await environment.database.db.insert(organizationRuntimes).values({
      organizationId: id,
      appHostnameSuffix: id,
    });
    await environment.database.db.insert(member).values({
      id: crypto.randomUUID(),
      userId: person.id,
      organizationId: id,
      role: "admin",
      createdAt: new Date(),
    });
  }

  const login = await environment.users.login({ userId: person.id });

  const context = await browser.newContext({
    baseURL: environment.configuration.PLATFORM_URL,
  });

  await context.addCookies(
    login.cookies.map((cookie) => ({
      ...cookie,
      domain: "localhost",
      sameSite: "Lax",
      secure: false,
    })),
  );

  return { person, alpha, beta, context };
};

test("confirms browser worker access before changing organization security", async ({
  browser,
}) => {
  const { alpha, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto(`/${alpha}/settings/security`);
    await page.waitForLoadState("networkidle");
    const control = page.getByRole("switch", { name: "Browser workers" });
    await expect(control).not.toBeChecked();
    await page.route("**/*", (route) =>
      route.request().method() === "POST" ? route.abort("failed") : route.continue(),
    );
    await control.click();
    await page.getByRole("button", { name: "Allow browser workers", exact: true }).click();
    await expect(control).not.toBeChecked();
    await expect(page.getByText("Couldn’t save browser worker settings. Try again.")).toBeVisible();
    await page.unrouteAll({ behavior: "wait" });
    await control.click();
    const dialog = page.getByRole("dialog", { name: "Allow browser workers?" });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(control).toBeFocused();
    await expect(control).not.toBeChecked();
    await control.press("Space");
    await dialog.getByRole("button", { name: "Allow browser workers" }).click();
    await expect(control).toBeChecked();
    await expect(control).toBeEnabled();
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(control).toBeChecked();
    environment.authControl.available(false);
    await control.click();
    await expect(control).not.toBeChecked();
    await expect(control).toBeEnabled();
    await expect(page.getByText(/Widefleet has not confirmed/)).toBeVisible();
  } finally {
    environment.authControl.available(true);
    await context.close();
  }
});

test("explains a locked browser worker switch on hover and keyboard focus", async ({ browser }) => {
  const { alpha, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto(`/${alpha}/settings/administration`);
    await page.waitForLoadState("networkidle");
    await page.getByRole("button", { name: "Manage settings externally" }).click();
    await expect(page.getByRole("button", { name: "Enable browser editing" })).toBeVisible();
    await page.goto(`/${alpha}/settings/security`);
    await page.waitForLoadState("networkidle");
    const locked = page.getByRole("group", { name: "Browser workers, externally managed" });
    const tooltip = page.getByRole("tooltip");
    await expect(locked.getByRole("switch")).toBeDisabled();
    await expect(tooltip).toBeHidden();
    await locked.hover();
    await expect(tooltip).toHaveText("Managed through the API or CLI.");
    await page.mouse.move(0, 0);
    await expect(tooltip).toBeHidden();
    await locked.focus();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tooltip).toBeHidden();
  } finally {
    await context.close();
  }
});

test("opens organization settings without installation reporting privileges", async ({
  browser,
}) => {
  const { alpha, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    const response = await page.goto(`/${alpha}/settings/company-sign-in`);

    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Company sign-in", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Privacy", exact: true })).toHaveCount(0);

    const current = await context.request.get("/api/v1/me", {
      headers: { "x-widefleet-organization": alpha },
    });

    expect(await current.json()).toMatchObject({
      admin: false,
      application: { organizationId: alpha, admin: true },
    });
  } finally {
    await context.close();
  }
});

test("asks which organization an MCP client connects and returns with it", async ({ browser }) => {
  const { beta, context } = await organizationSession(browser);

  try {
    const state = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
    const signIn = `/mcp/sign-in?${new URLSearchParams({ state })}`;

    const response = await context.request.get(signIn, { maxRedirects: 0 });
    expect(response.status()).toBe(303);
    const chooser = new URL(response.headers()["location"] ?? "invalid", "http://localhost");
    expect(chooser.pathname).toBe("/organizations");
    expect(chooser.searchParams.get("next")).toBe(`${signIn}&organization=[organization]`);

    // An organization the person cannot open asks again instead of connecting.
    const foreign = await context.request.get(`${signIn}&organization=unknown`, {
      maxRedirects: 0,
    });

    expect(new URL(foreign.headers()["location"] ?? "invalid", "http://localhost").pathname).toBe(
      "/organizations",
    );

    const page = await context.newPage();
    await page.goto(signIn);
    await expect(
      page.getByText("Choose the organization whose apps you want to connect."),
    ).toBeVisible();

    // Routes do not intercept redirected requests; observe the data-plane request instead.
    const reached = page.waitForRequest((request) =>
      request.url().startsWith("https://mcp.apps.localhost/"),
    );

    await page.getByRole("link", { name: /Beta/ }).click();

    const target = new URL((await reached).url());
    expect(target.pathname).toBe("/oauth/organization");
    expect(Object.fromEntries(target.searchParams)).toEqual({ state, organization: beta });
  } finally {
    await context.close();
  }
});

test("returns MCP sign-in directly for a person with one organization", async ({ browser }) => {
  const { person, alpha, beta, context } = await organizationSession(browser);

  try {
    await environment.database.db
      .delete(member)
      .where(and(eq(member.userId, person.id), eq(member.organizationId, beta)));
    const state = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");

    const response = await context.request.get(`/mcp/sign-in?${new URLSearchParams({ state })}`, {
      maxRedirects: 0,
    });

    expect(response.status()).toBe(303);
    const target = new URL(response.headers()["location"] ?? "invalid");
    expect(target.origin).toBe("https://mcp.apps.localhost");
    expect(target.pathname).toBe("/oauth/organization");
    expect(target.searchParams.get("state")).toBe(state);
    expect(target.searchParams.get("organization")).toBe(alpha);
  } finally {
    await context.close();
  }
});

test(`seals a secret in the browser so the control plane never receives the value`, async ({
  browser,
}) => {
  const { person, alpha, context } = await organizationSession(browser);

  try {
    const id = crypto.randomUUID();
    await environment.database.db.insert(apps).values({
      id,
      organizationId: alpha,
      ownerId: person.id,
      slug: "sealed-secrets",
      displayName: "Sealed secrets",
      hostname: `sealed-secrets-${alpha}.apps.localhost`,
    });

    const runtime = createSealing(parseKeyring(keySet(keyVersion("runtime")), "test"), "runtime");
    const page = await context.newPage();

    // Records every request body the page sends, including the binary form submissions that
    // the browser's request log does not expose.
    await page.addInitScript(() => {
      const send = globalThis.fetch;

      Object.assign(globalThis, {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          sessionStorage.setItem(
            `sent-${crypto.randomUUID()}`,
            await new Response(init?.body ?? null).text(),
          );

          return send(input, init);
        },
      });
    });

    const sent = () =>
      page.evaluate(() =>
        Array.from(
          { length: sessionStorage.length },
          (_, index) => sessionStorage.getItem(sessionStorage.key(index) ?? "") ?? "",
        ),
      );

    const save = async (name: string, value: string) => {
      // Before the page hydrates, the browser submits the form itself.
      await page.waitForLoadState("networkidle");
      await page.getByLabel("Name", { exact: true }).fill(name);
      await page.getByLabel("Value", { exact: true }).fill(value);
      await page.getByRole("button", { name: "Save secret", exact: true }).click();
      await expect(page.getByText(name, { exact: true })).toBeVisible();
      await expect(page.getByLabel("Value", { exact: true })).toBeEnabled();
      await expect(page.getByLabel("Value", { exact: true })).toHaveValue("");

      const [saved] = await environment.database.db.select().from(apps).where(eq(apps.id, id));

      return storedAppSecrets.parse(saved?.secrets)[name] ?? "";
    };

    // Until the runtime published a key, the page sends the value and the control plane
    // encrypts it.
    await page.goto(`/${alpha}/apps/${id}/secrets`);
    expect(sealedForRecipient(await save("EARLIER", "plain line"))).toBe(false);
    expect((await sent()).some((body) => body.includes("plain line"))).toBe(true);

    await environment.database.db
      .update(organizationRuntimes)
      .set({ appSecretKey: await runtime.recipientKey("app-secret-delivery") })
      .where(eq(organizationRuntimes.organizationId, alpha));
    await page.reload();

    const value = "-----BEGIN FIXTURE-----\nsealed line\n-----END FIXTURE-----";
    const stored = await save("TOKEN", value);

    // Only the runtime's keyring opens what the browser sent: the value as the hydrated form
    // submits it.
    expect(sealedForRecipient(stored)).toBe(true);
    expect(
      new TextDecoder().decode(
        await runtime.receive("app-secret-delivery", appSecretContext(id, "TOKEN"), stored),
      ),
    ).toBe(value);
    expect((await sent()).some((body) => body.includes(stored))).toBe(true);
    expect((await sent()).some((body) => body.includes("sealed line"))).toBe(false);

    // A browser that runs no script cannot seal. Its form has no field for the value, so
    // submitting it sends none and saves nothing.
    const plain = await browser.newContext({
      javaScriptEnabled: false,
      storageState: await context.storageState(),
    });

    try {
      const unscripted = await plain.newPage();
      const bodies: string[] = [];

      unscripted.on("request", (request) => bodies.push(request.postData() ?? ""));
      await unscripted.goto(`/${alpha}/apps/${id}/secrets`);
      await unscripted.getByLabel("Name", { exact: true }).fill("UNSCRIPTED");
      await unscripted.getByLabel("Value", { exact: true }).fill("unscripted line");
      await unscripted.getByRole("button", { name: "Save secret", exact: true }).click();
      await expect(unscripted.getByText("Enter a value", { exact: true })).toBeVisible();
      expect(bodies.some((body) => body.includes("UNSCRIPTED"))).toBe(true);
      expect(bodies.some((body) => body.includes("unscripted line"))).toBe(false);

      const [kept] = await environment.database.db.select().from(apps).where(eq(apps.id, id));

      expect(Object.keys(storedAppSecrets.parse(kept?.secrets)).sort()).toEqual([
        "EARLIER",
        "TOKEN",
      ]);
    } finally {
      await plain.close();
    }
  } finally {
    await context.close();
  }
});

test(`preserves multiline secrets and offers failed disconnection retries`, async ({ browser }) => {
  const { person, alpha, context } = await organizationSession(browser);

  try {
    const id = crypto.randomUUID();
    await environment.database.db.insert(apps).values({
      id,
      organizationId: alpha,
      ownerId: person.id,
      slug: "service-consumer",
      displayName: "Service consumer",
      hostname: `service-consumer-${alpha}.apps.localhost`,
    });
    const page = await context.newPage();
    await page.goto(`/${alpha}/apps/${id}/secrets`);
    const value = "-----BEGIN FIXTURE-----\nfirst line\nsecond line\n-----END FIXTURE-----";
    await page.getByLabel("Name", { exact: true }).fill("TOKEN");
    await page.getByLabel("Value", { exact: true }).fill(value);
    await page.getByRole("button", { name: "Save secret", exact: true }).click();
    await expect(page.getByText("TOKEN", { exact: true })).toBeVisible();
    const [saved] = await environment.database.db.select().from(apps).where(eq(apps.id, id));
    const encrypted = storedAppSecrets.parse(saved?.secrets)["TOKEN"];

    if (!encrypted) throw new Error("Missing saved secret");
    expect(
      await environment.encryption.decrypt(
        { kind: "app-secret", organizationId: alpha, appId: id, name: "TOKEN" },
        encrypted,
      ),
    ).toBe(value.replaceAll("\n", "\r\n"));
    const entry = await seedDeployment(environment.database.db, { appId: id, bindings: [] });
    await environment.database.db.insert(deployments).values({
      id: entry.command.id,
      appId: id,
      artifactId: entry.artifact.id,
      status: "succeeded",
      requestId: crypto.randomUUID(),
    });
    await environment.database.db
      .update(apps)
      .set({
        activeDeploymentId: entry.command.id,
        capabilityRevision: 2,
        appliedCapabilityRevision: 1,
        appliedCapabilities: {
          revision: 1,
          grants: { API: { app: crypto.randomUUID(), entrypoint: "Reader" } },
        },
        capabilityError: "Synthetic disconnection failure",
      })
      .where(eq(apps.id, id));
    await page.goto(`/${alpha}/apps/${id}/connections`);

    await page.waitForLoadState("networkidle");
    await page.locator("summary").filter({ hasText: "API" }).click();
    await page.getByRole("button", { name: "Retry disconnection", exact: true }).click();
    await expect(page).toHaveURL(
      `${environment.configuration.PLATFORM_URL}/${alpha}/apps/${id}/connections`,
    );
    // The URL is unchanged by this form. Wait for the mutation's result before
    // reloading, otherwise navigation can cancel the enhanced form request.
    await expect(
      page.getByRole("button", {
        name: "Removal pending",
        exact: true,
        includeHidden: true,
      }),
    ).toBeDisabled();
    await page.reload();
    await page.locator("summary").filter({ hasText: "API" }).click();
    await expect(page.getByRole("button", { name: "Removal pending", exact: true })).toBeDisabled();
    const [retried] = await environment.database.db.select().from(apps).where(eq(apps.id, id));
    expect(retried).toMatchObject({
      capabilities: {},
      capabilityError: null,
      capabilityRevision: 2,
    });
  } finally {
    await context.close();
  }
});

test(`chooses the people and groups who may use an app by name`, async ({ browser }) => {
  const { person, alpha, context } = await organizationSession(browser);

  try {
    const people = new Map<string, string>();

    for (const name of ["Anna Schmidt", "Ben Krause", "Clara Vogt", "Dana Meyer", "Fiona Weber"]) {
      const user = environment.users.createUser({
        name,
        email: `${name.split(" ")[0]?.toLowerCase()}-${crypto.randomUUID()}@example.test`,
        emailVerified: true,
      });

      await environment.users.saveUser(user);
      people.set(name, user.id);
      await environment.database.db.insert(member).values({
        id: crypto.randomUUID(),
        userId: user.id,
        organizationId: alpha,
        role: "member",
        createdAt: new Date(),
      });
    }

    const [service, dispatch, night] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];

    await environment.database.db.insert(team).values([
      { id: service, name: "Field service", organizationId: alpha, createdAt: new Date() },
      { id: dispatch, name: "Field dispatch", organizationId: alpha, createdAt: new Date() },
      { id: night, name: "Night shift", organizationId: alpha, createdAt: new Date() },
    ]);

    // A team larger than one page of members.
    for (let index = 1; index <= 30; index += 1) {
      const user = environment.users.createUser({
        name: `Worker ${String(index).padStart(2, "0")}`,
        email: `worker-${index}-${crypto.randomUUID()}@example.test`,
        emailVerified: true,
      });

      await environment.users.saveUser(user);
      await environment.database.db.insert(member).values({
        id: crypto.randomUUID(),
        userId: user.id,
        organizationId: alpha,
        role: "member",
        createdAt: new Date(),
      });
      await environment.database.db.insert(teamMember).values({
        id: crypto.randomUUID(),
        teamId: night,
        userId: user.id,
        createdAt: new Date(),
      });
    }

    await environment.database.db.insert(teamMember).values(
      [
        [service, "Anna Schmidt"],
        [service, "Ben Krause"],
        [service, "Clara Vogt"],
        [dispatch, "Dana Meyer"],
      ].map(([teamId = "", name = ""]) => ({
        id: crypto.randomUUID(),
        teamId,
        userId: people.get(name) ?? "",
        createdAt: new Date(),
      })),
    );

    const id = crypto.randomUUID();
    await environment.database.db.insert(apps).values({
      id,
      organizationId: alpha,
      ownerId: person.id,
      slug: "field-reports",
      displayName: "Field reports",
      hostname: `field-reports-${alpha}.apps.localhost`,
    });

    const allowed = async () =>
      (
        await environment.database.db
          .select({ groups: apps.accessGroups })
          .from(apps)
          .where(eq(apps.id, id))
      )[0]?.groups;

    const allowedPeople = async () =>
      (
        await environment.database.db
          .select({ people: apps.accessPeople })
          .from(apps)
          .where(eq(apps.id, id))
      )[0]?.people;

    const page = await context.newPage();
    await page.goto(`/${alpha}/apps/${id}/access`);
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("All signed-in users", { exact: true })).toBeVisible();

    const picker = page.getByRole("combobox", { name: "Add a person or group" });
    await picker.fill("Field");
    const option = page.getByRole("option", { name: /^Field service/ });
    await expect(option).toContainText("Anna Schmidt, Ben Krause and more");
    await expect(page.getByRole("option", { name: /^Field dispatch/ })).toContainText("Dana Meyer");
    await option.click();

    const rows = page.getByRole("list", { name: "Allowed people and groups" });
    await expect(rows.getByText("Field service", { exact: true })).toBeVisible();
    await expect.poll(allowed).toEqual([service]);

    // People are found in the same search as groups and allowed besides them.
    await picker.fill("Fi");
    const fiona = page.getByRole("option", { name: /Fiona Weber/ });
    await expect(fiona).toBeVisible();
    await expect(page.getByRole("option", { name: /^Field dispatch/ })).toBeVisible();
    await fiona.click();
    await expect(rows.getByText("Fiona Weber", { exact: true })).toBeVisible();
    await expect.poll(allowedPeople).toEqual([
      {
        issuer: `${environment.configuration.PLATFORM_URL}/api/auth`,
        subject: people.get("Fiona Weber"),
      },
    ]);
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(rows.getByText("Fiona Weber", { exact: true })).toBeVisible();

    // The members are listed in full on request.
    await rows.getByRole("button", { name: /^Anna Schmidt, Ben Krause and more/ }).click();
    await expect(
      page.getByRole("list", { name: "Members of Field service" }).getByRole("listitem"),
    ).toHaveText([/Anna Schmidt/, /Ben Krause/, /Clara Vogt/]);

    // A large team's members are read a page at a time.
    await picker.fill("Night");
    await page.getByRole("option", { name: /^Night shift/ }).click();
    await expect.poll(allowed).toEqual([service, night].sort());
    await rows.getByRole("button", { name: /^Anna Schmidt, Ben Krause and more/ }).click();
    await rows.getByRole("button", { name: /^Worker 01, Worker 02 and more/ }).click();

    const workers = page
      .getByRole("list", { name: "Members of Night shift" })
      .getByRole("listitem");

    await expect(workers).toHaveCount(25);
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(workers).toHaveCount(30);
    await expect(workers.nth(25)).toContainText("Worker 26");
    await expect(workers.nth(29)).toContainText("Worker 30");

    for (const name of ["Fiona Weber", "Field service", "Night shift"])
      await page.getByRole("button", { name: `Remove ${name}` }).click();
    await expect(page.getByText("All signed-in users", { exact: true })).toBeVisible();
    await expect.poll(allowed).toEqual([]);
    await expect.poll(allowedPeople).toEqual([]);
  } finally {
    await context.close();
  }
});

test(`opens the only organization without visiting the chooser`, async ({ browser }) => {
  const { person, alpha, beta, context } = await organizationSession(browser);
  await environment.database.db
    .delete(member)
    .where(and(eq(member.userId, person.id), eq(member.organizationId, beta)));

  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}/${alpha}`);
    await expect(page.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test(`renames an app in the organization a tab shows while another tab opens another`, async ({
  browser,
}) => {
  const { person, alpha, beta, context } = await organizationSession(browser);

  try {
    const id = crypto.randomUUID();
    await environment.database.db.insert(apps).values({
      id,
      organizationId: alpha,
      ownerId: person.id,
      slug: "parallel",
      displayName: "Parallel",
      hostname: `parallel-${alpha}.apps.localhost`,
    });
    const first = await context.newPage();
    const second = await context.newPage();
    await first.goto(`/${alpha}/apps/${id}`);
    await expect(first.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
    await first.waitForLoadState("networkidle");
    await first.getByRole("button", { name: "Edit name" }).click();
    const name = first.getByRole("textbox", { name: "Name", exact: true });
    await expect(
      first.locator("form", { has: name }).locator('input[name^="organizationId/"]'),
    ).toHaveValue(alpha);
    await name.fill("Alpha tab app");

    await second.goto(`/${beta}`);
    await expect(second.getByRole("link", { name: "Choose organization: Beta" })).toBeVisible();

    await name.press("Enter");
    await expect(first.getByRole("heading", { level: 1 })).toHaveText("Alpha tab app");

    const records = await environment.database.db
      .select({ displayName: apps.displayName })
      .from(apps)
      .where(eq(apps.id, id));

    expect(records).toEqual([{ displayName: "Alpha tab app" }]);
  } finally {
    await context.close();
  }
});

for (const activeOrganizationId of [null, "unavailable"]) {
  test(`opens an app link whatever the session's organization is ${activeOrganizationId}`, async ({
    browser,
  }) => {
    const { person, alpha, context } = await organizationSession(browser);

    try {
      await environment.database.db
        .update(session)
        .set({ activeOrganizationId })
        .where(eq(session.userId, person.id));

      const appId = crypto.randomUUID();
      await environment.database.db.insert(apps).values({
        id: appId,
        organizationId: alpha,
        ownerId: person.id,
        slug: "linked-app",
        displayName: "Linked app",
        hostname: `linked-app-${alpha}.apps.localhost`,
      });
      const destination = `/${alpha}/apps/${appId}?q=linked%20app&view=overview`;
      const page = await context.newPage();
      await page.goto(destination);
      await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}${destination}`);
      await expect(page.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Linked app", exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  });
}

test(`hides organizations a person cannot open`, async ({ browser }) => {
  const { person, beta, context } = await organizationSession(browser);

  try {
    await environment.database.db
      .delete(member)
      .where(and(eq(member.userId, person.id), eq(member.organizationId, beta)));
    const page = await context.newPage();

    for (const path of [`/${beta}`, `/${beta}/apps`, "/unknown-organization/apps"]) {
      expect((await page.goto(path))?.status(), path).toBe(404);
      await expect(page.getByRole("heading", { name: "Nothing here yet." })).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test(`asks for the organization at the start page and opens the chosen one`, async ({
  browser,
}) => {
  const { beta, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto("/");
    await expect(page).toHaveURL(/\/organizations\?next=/);
    await page.getByRole("link", { name: /^Beta admin$/i }).click();
    await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}/${beta}`);
    await expect(page.getByRole("link", { name: "Choose organization: Beta" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test(`rejects external destinations in the chooser`, async ({ browser }) => {
  const { alpha, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto("/organizations?next=%2F%2Fexternal.example.test");
    const link = page.getByRole("link", { name: /^Alpha admin$/i });
    await expect(link).toHaveAttribute("href", `/${alpha}`);
    await link.click();
    await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}/${alpha}`);
    await expect(page.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("serves app icons from the workspace address of the app's organization", async ({
  browser,
}) => {
  const { person, alpha, beta, context } = await organizationSession(browser);
  const appId = crypto.randomUUID();
  const artifactId = crypto.randomUUID();
  const deploymentId = crypto.randomUUID();
  const bytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  const hash = hashAsset("/favicon.svg", bytes);

  try {
    await environment.database.db.insert(apps).values({
      id: appId,
      organizationId: alpha,
      ownerId: person.id,
      slug: "icon-app",
      displayName: "Icon app",
      hostname: `icon-app-${alpha}.apps.localhost`,
    });
    await environment.database.db.insert(artifacts).values({
      id: artifactId,
      appId,
      manifest: { "/favicon.svg": { hash, size: bytes.length } },
      modules: [],
      metadata: workerMetadata.parse({
        main_module: "worker.js",
        compatibility_date: "2026-10-01",
        assets: { upload_session: artifactId },
      }),
    });
    await environment.database.db.insert(deployments).values({
      id: deploymentId,
      appId,
      artifactId,
      status: "succeeded",
      requestId: crypto.randomUUID(),
    });
    await environment.database.db
      .update(apps)
      .set({ state: "active", webEnabled: true, activeDeploymentId: deploymentId })
      .where(eq(apps.id, appId));
    await storage.send(
      new PutObjectCommand({
        Bucket: environment.environment.S3_BUCKET,
        Key: `apps/${appId}/assets/${hash}`,
        Body: bytes,
      }),
    );
    const icon = `/apps/${appId}/icon?deployment=${deploymentId}`;

    const response = await context.request.get(`/${alpha}${icon}`);
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toBe("image/svg+xml");
    expect(response.headers()["cache-control"]).toBe("private, max-age=31536000, immutable");
    expect(new Uint8Array(await response.body())).toEqual(bytes);

    // Another organization's address does not reveal the app, and invalid IDs are missing too.
    for (const path of [`/${beta}${icon}`, "/unknown-organization" + icon, `/${alpha}/apps/x/icon`])
      expect((await context.request.get(path)).status(), path).toBe(404);

    // Without a session, existing and missing apps both lead to sign-in.
    const anonymous = await browser.newContext({
      baseURL: environment.configuration.PLATFORM_URL,
    });

    try {
      for (const id of [appId, crypto.randomUUID()]) {
        const signIn = await anonymous.request.get(`/${alpha}/apps/${id}/icon`, {
          maxRedirects: 0,
        });

        expect(signIn.status()).toBe(303);
        expect(new URL(signIn.headers()["location"] ?? "", "http://localhost").pathname).toBe(
          "/sign-in",
        );
      }
    } finally {
      await anonymous.close();
    }
  } finally {
    await environment.database.db.delete(apps).where(eq(apps.id, appId));
    await context.close();
  }
});

test("switches organizations from the sidebar menu", async ({ browser }) => {
  const { alpha, beta, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto(`/${alpha}`);
    // Before hydration the trigger is a plain link to the chooser.
    await page.waitForLoadState("networkidle");
    await page.getByRole("link", { name: "Choose organization: Alpha" }).click();
    // The switch navigates within the page instead of loading a new document.
    await page.evaluate(() => Object.assign(window, { organizationSwitchMarker: true }));
    await page.getByRole("menuitem", { name: /Beta/ }).click();
    await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}/${beta}`);
    await expect(page.getByRole("link", { name: "Choose organization: Beta" })).toBeVisible();
    expect(await page.evaluate(() => "organizationSwitchMarker" in window)).toBe(true);

    // Plain digits pick an organization while the menu is open.
    await page.waitForLoadState("networkidle");
    await page.getByRole("link", { name: "Choose organization: Beta" }).click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("1");
    await expect(page).toHaveURL(`${environment.configuration.PLATFORM_URL}/${alpha}`);
    await expect(page.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
  } finally {
    await context.close();
  }
});

test("keeps an open tab on its organization after another tab switches", async ({ browser }) => {
  const { person, alpha, beta, context } = await organizationSession(browser);

  try {
    const id = crypto.randomUUID();
    await environment.database.db.insert(apps).values({
      id,
      organizationId: alpha,
      ownerId: person.id,
      slug: "unfinished",
      displayName: "Unfinished",
      hostname: `unfinished-${alpha}.apps.localhost`,
    });
    const first = await context.newPage();
    const second = await context.newPage();
    await first.goto(`/${alpha}/apps/${id}`);
    await expect(first.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
    await first.waitForLoadState("networkidle");
    await first.getByRole("button", { name: "Edit name" }).click();
    const name = first.getByRole("textbox", { name: "Name", exact: true });
    await name.fill("Unfinished Alpha app");

    await second.goto(`/${beta}`);
    await expect(second.getByRole("link", { name: "Choose organization: Beta" })).toBeVisible();

    // Returning to a tab fires visibilitychange. Headless pages stay visible, so dispatch it.
    const recheck = first.waitForRequest((request) => request.url().includes("/getWorkspace"));
    await first.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    const workspaceQuery = (await recheck).url();
    await expect(first.getByRole("link", { name: "Choose organization: Alpha" })).toBeVisible();
    await expect(name).toHaveValue("Unfinished Alpha app");
    await expect(
      first.locator("form", { has: name }).locator('input[name^="organizationId/"]'),
    ).toHaveValue(alpha);

    // The same recheck after the session ended sends the tab to sign-in.
    const anonymous = await browser.newContext();

    try {
      const response = await anonymous.request.get(workspaceQuery);
      const { data } = z.object({ data: z.string() }).parse(await response.json());
      expect(JSON.parse(data)).toEqual([{ redirect: 1 }, "/sign-in"]);
    } finally {
      await anonymous.close();
    }
  } finally {
    await context.close();
  }
});

test("shows an uploaded organization logo in the organization menu", async ({ browser }) => {
  const { alpha, context } = await organizationSession(browser);

  try {
    const page = await context.newPage();
    await page.goto(`/${alpha}/settings/general`);
    await page.waitForLoadState("networkidle");
    const trigger = page.getByRole("link", { name: "Choose organization: Alpha" });
    await expect(trigger.locator("img")).toHaveCount(0);

    // A wide SVG becomes a square raster image before it leaves the browser.
    await page.locator('input[type="file"]').setInputFiles({
      name: "logo.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100"><rect width="200" height="100" fill="#c8102e"/></svg>',
      ),
    });
    await expect(trigger.locator("img")).toBeVisible();
    await expect(page.getByRole("button", { name: "Change logo" })).toBeVisible();

    const storedLogo = async () => {
      const [record] = await environment.database.db
        .select({ logo: organization.logo })
        .from(organization)
        .where(eq(organization.id, alpha));

      return record?.logo ?? null;
    };

    // The new logo shows before the server confirms it.
    await expect
      .poll(storedLogo)
      .toMatch(new RegExp(`^/organizations/${alpha}/logo\\?v=[0-9a-f]{16}$`));
    const stored = { logo: await storedLogo() };
    const logo = await context.request.get(stored?.logo ?? "");
    expect(logo.headers()["content-type"]).toBe("image/png");

    const unchanged = await context.request.get(stored?.logo ?? "", {
      headers: { "if-none-match": logo.headers()["etag"] ?? "" },
    });

    expect(unchanged.status()).toBe(304);

    // The logo shows after a reload and in the menu entry of every organization it belongs to.
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(trigger.locator("img")).toHaveAttribute("src", stored?.logo ?? "");
    await trigger.click();
    await expect(page.getByRole("menuitem", { name: /Alpha/ }).locator("img")).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /Beta/ }).locator("img")).toHaveCount(0);
    await page.keyboard.press("Escape");

    // The organization chooser shows it too.
    await page.goto("/organizations");
    await expect(
      page.getByRole("link", { name: /Alpha/ }).locator(`img[src="${stored?.logo ?? ""}"]`),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: /Beta/ }).locator("img")).toHaveCount(0);
    await page.goBack();
    await page.waitForLoadState("networkidle");

    // Only members read it.
    const outsider = environment.users.createUser({
      name: "Outsider",
      email: `outsider-${crypto.randomUUID()}@example.test`,
    });

    await environment.users.saveUser(outsider);
    const outsiderLogin = await environment.users.login({ userId: outsider.id });

    const denied = await fetch(`${environment.configuration.PLATFORM_URL}${stored?.logo ?? ""}`, {
      headers: {
        cookie: outsiderLogin.cookies.map(({ name, value }) => `${name}=${value}`).join("; "),
      },
    });

    expect(denied.status).toBe(404);

    await page.getByRole("button", { name: "Remove logo" }).click();
    await expect(trigger.locator("img")).toHaveCount(0);
    await expect(trigger.getByText("A", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Upload logo" })).toBeVisible();
    await expect.poll(storedLogo).toBeNull();
    await page.reload();
    await page.waitForLoadState("networkidle");
    await expect(trigger.locator("img")).toHaveCount(0);
    expect((await context.request.get(stored?.logo ?? "")).status()).toBe(404);

    const remaining = await storage.send(
      new ListObjectsV2Command({
        Bucket: environment.environment.S3_BUCKET,
        Prefix: `organizations/${alpha}/logo/`,
      }),
    );

    expect(remaining.KeyCount).toBe(0);
  } finally {
    await context.close();
  }
});
