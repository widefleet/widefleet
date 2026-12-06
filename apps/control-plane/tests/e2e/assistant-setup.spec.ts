import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { member, organization } from "../../src/lib/server/auth-schema.ts";
import { organizationRuntimes } from "../../src/lib/server/schema.ts";
import { createTestEnvironment } from "../environment.ts";

let environment: Awaited<ReturnType<typeof createTestEnvironment>>;

let server: ReturnType<typeof spawn>;

let logs = "";

test.setTimeout(60_000);

test.beforeAll(async () => {
  environment = await createTestEnvironment();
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

  await environment?.close();
});

test.afterEach(async ({ browserName }, info) => {
  if (info.status !== info.expectedStatus)
    await info.attach(`${browserName}-server-log`, { body: logs, contentType: "text/plain" });
});

test("guides a member to connect an AI assistant to this installation", async ({ browser }) => {
  const person = environment.users.createUser({
    name: "Assistant Setup",
    email: `assistant-setup-${crypto.randomUUID()}@example.test`,
  });

  await environment.users.saveUser(person);
  const id = crypto.randomUUID();
  // A slug unlike the ID, so the page shows which of them names the organization.
  const slug = `assistant-setup-${id.slice(0, 8)}`;
  await environment.database.db.insert(organization).values({
    id,
    name: "Assistant Setup",
    slug,
    createdAt: new Date(),
  });
  await environment.database.db
    .insert(organizationRuntimes)
    .values({ organizationId: id, appHostnameSuffix: id });
  await environment.database.db.insert(member).values({
    id: crypto.randomUUID(),
    userId: person.id,
    organizationId: id,
    role: "member",
    createdAt: new Date(),
  });
  const login = await environment.users.login({ userId: person.id });
  const context = await browser.newContext({ baseURL: environment.configuration.PLATFORM_URL });

  await context.addCookies(
    login.cookies.map((cookie) => ({
      ...cookie,
      domain: "localhost",
      sameSite: "Lax",
      secure: false,
    })),
  );

  try {
    const page = await context.newPage();
    await page.goto(`/${slug}`);
    await page.waitForLoadState("networkidle");
    await page
      .getByRole("complementary")
      .getByRole("link", { name: "Connect your AI assistant" })
      .click();
    await expect(
      page.getByRole("heading", { name: "Connect your AI assistant", level: 1 }),
    ).toBeVisible();
    // A local installation opens on an assistant that can reach it.
    await expect(
      page.getByRole("heading", { name: "Add Widefleet to Claude Code", exact: true }),
    ).toBeVisible();
    await page.getByRole("tab", { name: "Claude", exact: true }).click();

    // The organization's own address on the installation's MCP server, which hosted
    // assistants cannot reach on a local domain.
    const mcpUrl = `https://mcp.apps.localhost/mcp/${slug}`;
    await expect(page.getByText(mcpUrl, { exact: true })).toBeVisible();
    await expect(page.getByText("cannot reach this local installation")).toBeVisible();

    // The CLI stays folded away below the guides.
    const login = page.getByText(`widefleet login --url ${environment.configuration.PLATFORM_URL}`);
    await expect(login).toBeHidden();
    await page.getByText("Use the CLI yourself").click();
    await expect(login).toBeVisible();

    // The Widefleet plugin names Widefleet Cloud, so another installation adds its own server.
    await page.getByRole("tab", { name: "Claude Code" }).click();
    await expect(page).toHaveURL(/\?assistant=claude-code$/);
    await expect(page.getByRole("heading", { name: "Add Widefleet to Claude Code" })).toBeVisible();
    await expect(
      page.getByText(`claude mcp add --transport http widefleet ${mcpUrl}`),
    ).toBeVisible();
    await expect(page.getByText("cannot reach this local installation")).toBeHidden();

    await page.getByRole("tab", { name: "Cursor" }).click();
    const cursor = page.getByRole("link", { name: "Open in Cursor" });
    await expect(cursor).toHaveAttribute(
      "href",
      `cursor://anysphere.cursor-deeplink/mcp/install?name=widefleet&config=${btoa(JSON.stringify({ url: mcpUrl }))}`,
    );
    await expect(page.getByRole("button", { name: "Copy prompt" })).toBeVisible();

    // A shared link opens the same guide.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Add Widefleet to Cursor" })).toBeVisible();
  } finally {
    await context.close();
  }
});
