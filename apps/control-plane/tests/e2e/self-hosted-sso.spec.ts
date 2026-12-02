import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { ssoProvider } from "../../src/lib/server/auth-schema.ts";
import { organizationSettings } from "../../src/lib/server/schema.ts";
import { createTestEnvironment, linkCompanyAccount } from "../environment.ts";

test.use({ baseURL: "http://localhost:25435" });

test("configures self-hosted SSO without a company domain or DNS proof", async ({ page }) => {
  const environment = await createTestEnvironment("http://localhost:25435", undefined, {
    trustProvider: true,
    allowEmailAccountLinking: true,
  });

  await environment.database.db.delete(ssoProvider);
  await environment.database.db.update(organizationSettings).set({ ssoRequired: false });

  const server = spawn(process.execPath, ["build"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: {
      ...process.env,
      ...environment.environment,
      LOGIN_CODE_DELIVERY: "console",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "25435",
      PROTOCOL_HEADER: "x-forwarded-proto",
      SHUTDOWN_TIMEOUT: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  server.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    logs += chunk;
  });
  server.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    logs += chunk;
  });

  try {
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
        { timeout: 15000 },
      )
      .toBe(true);
    await page.goto("/sign-in?next=/widefleet/settings/company-sign-in");
    await page.getByLabel("Email", { exact: true }).fill(environment.owner.email);
    await page.getByRole("button", { name: "Continue with email", exact: true }).click();
    await expect.poll(() => logs.match(/code is (\d{6})/)?.[1]).toBeTruthy();
    await page
      .getByLabel("Sign-in code", { exact: true })
      .fill(z.string().parse(logs.match(/code is (\d{6})/)?.[1]));
    await page.getByRole("button", { name: "Verify and sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/settings\/company-sign-in$/);
    await page.getByRole("link", { name: "Set up company SSO", exact: true }).click();
    await page.getByRole("button", { name: /^Microsoft Entra/ }).click();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const domain = page.getByLabel("Company email domain (optional)");
    await expect(domain).not.toHaveAttribute("required");
    await page
      .getByLabel("Issuer URL")
      .fill(
        `${environment.environment.ENTRA_AUTHORITY}/${environment.environment.ENTRA_TENANT_ID}/v2.0`,
      );
    await page
      .getByLabel("Client ID", { exact: true })
      .fill(environment.environment.ENTRA_CLIENT_ID);
    await page
      .getByLabel("Client secret", { exact: true })
      .fill(environment.environment.ENTRA_CLIENT_SECRET);
    await page.getByRole("button", { name: "Save and continue", exact: true }).click();
    await expect(
      page.getByText(
        "This installation trusts its configured identity provider. DNS verification is not required.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page.getByRole("button", { name: "Test company sign-in" })).toBeVisible();
    await expect(
      page.getByText(
        "The installation operator allows matching email addresses to link existing accounts.",
        { exact: true },
      ),
    ).toBeVisible();

    await page.getByRole("link", { name: "Manage connection", exact: true }).click();
    await page.waitForLoadState("networkidle");
    await expect(page.getByText("No email domains", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add domain", exact: true }).click();
    await page.getByLabel("Domain", { exact: true }).fill("example.test");
    await page.getByRole("dialog").getByRole("button", { name: "Add domain", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Email domains" })).toContainText("example.test");
    await expect(page.getByRole("button", { name: "Verify", exact: true })).toHaveCount(0);

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page.screenshot({
          path: `../../.local/sso-domains-${theme}-${width}.png`,
          fullPage: true,
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
    }

    await page.getByRole("button", { name: "Remove example.test", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("No email domains", { exact: true })).toBeVisible();

    await expect(page.getByText("No embedding hosts", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add host", exact: true }).click();
    await page.getByLabel("Origin", { exact: true }).fill("http://teams.example.test");
    await page.getByRole("dialog").getByRole("button", { name: "Add host", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Use an HTTPS origin");
    await page.getByLabel("Origin", { exact: true }).fill("https://*.Teams.example.test");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Embedding hosts" })).toContainText(
      "https://*.teams.example.test",
    );

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page.screenshot({
          path: `../../.local/sso-embedding-${theme}-${width}.png`,
          fullPage: true,
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
    }

    await page.setViewportSize({ width: 1280, height: 960 });
    // Saving an open connection form must not restore a host removed meanwhile.
    await page.getByRole("button", { name: "Edit configuration", exact: true }).click();
    await page
      .getByRole("button", { name: "Remove https://*.teams.example.test", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page.getByText("No embedding hosts", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Edit configuration", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("No embedding hosts", { exact: true })).toBeVisible();
    // Person fields belong to the directory connection, which apps read people through.
    await expect(page.getByRole("heading", { name: "Person fields" })).toHaveCount(0);
    await page.getByRole("button", { name: "Edit configuration", exact: true }).click();
    await page.getByText("Advanced settings", { exact: true }).click();
    await page.getByLabel("Connect Microsoft Graph", { exact: true }).check();
    await expect(page.getByRole("group", { name: "Directory" })).toContainText(
      "User.Read.All and GroupMember.Read.All",
    );

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page
          .getByRole("group", { name: "Directory" })
          .screenshot({ path: `../../.local/sso-directory-${theme}-${width}.png` });
      }
    }

    await page.setViewportSize({ width: 1280, height: 960 });
    await page.getByLabel("Directory client ID", { exact: true }).fill("directory-client");
    await page.getByLabel("Directory client secret", { exact: true }).fill("directory-secret");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Person fields" })).toBeVisible();
    await expect(page.getByText("No additional fields", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Name in apps", { exact: true }).fill("personnel number");
    await page.getByLabel("Entra property", { exact: true }).fill("employeeId");
    await page.getByRole("dialog").getByRole("button", { name: "Add field", exact: true }).click();
    await expect(page.getByRole("dialog").getByRole("alert")).toContainText(
      "Start the name with a letter",
    );

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page.screenshot({
          path: `../../.local/sso-person-field-dialog-${theme}-${width}.png`,
        });
      }
    }

    await page.setViewportSize({ width: 1280, height: 960 });
    await page.getByLabel("Name in apps", { exact: true }).fill("personnelNumber");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Name in apps", { exact: true }).fill("costCenter");
    await page.getByLabel("Entra property", { exact: true }).fill("employeeOrgData.costCenter");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByRole("list", { name: "Person fields" })).toContainText(
      "employeeOrgData.costCenter",
    );

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page.screenshot({
          path: `../../.local/sso-person-fields-${theme}-${width}.png`,
          fullPage: true,
        });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
    }

    await page.setViewportSize({ width: 1280, height: 960 });

    const savedFields = async () => {
      const [saved] = await environment.database.db
        .select({ settings: organizationSettings.settings })
        .from(organizationSettings)
        .where(eq(organizationSettings.organizationId, "widefleet"));

      return z.object({ directoryFields: z.unknown() }).parse(saved?.settings).directoryFields;
    };

    // The list shows a change at once and keeps it once the settings are saved.
    await expect.poll(savedFields).toEqual([
      { name: "personnelNumber", source: "employeeId" },
      { name: "costCenter", source: "employeeOrgData.costCenter" },
    ]);
    await page.getByRole("button", { name: "Remove costCenter", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("list", { name: "Person fields" })).not.toContainText("costCenter");
    await expect.poll(savedFields).toEqual([{ name: "personnelNumber", source: "employeeId" }]);

    // A change the server refuses disappears again, and a toast says which one.
    await page.route("**/_app/remote/**", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 503, json: { message: "Settings are unavailable." } })
        : route.continue(),
    );
    await page.getByRole("button", { name: "Add field", exact: true }).click();
    await page.getByLabel("Name in apps", { exact: true }).fill("badge");
    await page.getByLabel("Entra property", { exact: true }).fill("employeeType");
    await page.keyboard.press("Enter");
    await expect(page.getByText("Could not add badge.", { exact: true })).toBeVisible();
    await expect(page.getByRole("list", { name: "Person fields" })).not.toContainText("badge");
    await page.unroute("**/_app/remote/**");
    expect(await savedFields()).toEqual([{ name: "personnelNumber", source: "employeeId" }]);
    // A completed company sign-in links the administrator, which activation requires.
    await linkCompanyAccount(environment.database.db, environment.owner.id);
    await page.goto("/widefleet/settings/company-sign-in/setup?step=activate");
    await page.waitForLoadState("networkidle");

    for (const theme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: theme });

      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 960 });
        await page.screenshot({ path: `../../.local/sso-${theme}-${width}.png`, fullPage: true });
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
      }
    }

    await page.setViewportSize({ width: 1280, height: 960 });
    await page.getByRole("button", { name: "Activate company SSO", exact: true }).focus();
    await page.keyboard.press("Enter");
    // Activation sends the browser to the identity provider; wait for it before leaving the page.
    await page.waitForURL(
      (url) =>
        url.origin === environment.environment.ENTRA_AUTHORITY &&
        url.pathname === "/oauth2/v2.0/authorize",
    );
    await expect
      .poll(
        async () =>
          (
            await environment.database.db
              .select()
              .from(organizationSettings)
              .where(eq(organizationSettings.organizationId, "widefleet"))
          )[0]?.ssoRequired,
      )
      .toBe(true);
    const [stored] = await environment.database.db.select().from(ssoProvider);
    expect(stored).toMatchObject({ domain: "", domainVerified: false });
    await expect
      .poll(() => environment.authControl.read().configuration?.clientId)
      .toBe(environment.environment.ENTRA_CLIENT_ID);
    await page.goto("/sign-in");
    await expect(page.getByRole("button", { name: /Microsoft/ })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with email" })).toHaveCount(0);
  } finally {
    server.kill();

    if (server.exitCode === null) await once(server, "exit");
    await environment.close();
  }
});
