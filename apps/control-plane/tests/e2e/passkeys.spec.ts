import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { organizationSettings } from "../../src/lib/server/schema.ts";
import { ssoProvider } from "../../src/lib/server/auth-schema.ts";
import { createTestEnvironment } from "../environment.ts";

test("register, rename, sign in with and remove a passkey", async ({ context, page }) => {
  const environment = await createTestEnvironment();
  await environment.database.db.update(organizationSettings).set({ ssoRequired: false });
  await environment.database.db.update(ssoProvider).set({ domainVerified: true });

  const server = spawn(process.execPath, ["build"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: {
      ...process.env,
      ...environment.environment,
      LOGIN_CODE_DELIVERY: "console",
      NODE_ENV: "production",
      HOST: "127.0.0.1",
      PORT: "25430",
      PROTOCOL_HEADER: "x-forwarded-proto",
      SHUTDOWN_TIMEOUT: "1",
    },
    stdio: "inherit",
  });

  try {
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(environment.configuration.PLATFORM_URL + "/healthz")).ok;
          } catch {
            return false;
          }
        },
        { timeout: 15000 },
      )
      .toBe(true);
    const client = await context.newCDPSession(page);
    await client.send("WebAuthn.enable");
    await client.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    const login = await environment.users.login({ userId: environment.owner.id });
    await context.addCookies(
      login.cookies.map((cookie) => ({
        ...cookie,
        domain: "localhost",
        sameSite: "Lax",
        secure: false,
      })),
    );
    await page.goto("/widefleet/account");
    await page.getByRole("button", { name: "Add passkey" }).click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByLabel("Passkey name").fill("My laptop");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("My laptop")).toBeVisible();
    await context.clearCookies();
    await environment.database.db
      .update(organizationSettings)
      .set({ ssoRequired: true, domainSsoRequired: true });
    await page.goto("/sign-in?organization=widefleet");
    await expect(page.getByRole("button", { name: "Sign in with a passkey" })).toHaveCount(0);
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page.getByText("Your organization requires company sign-in.")).toBeVisible();
    await environment.database.db
      .update(organizationSettings)
      .set({ ssoRequired: false, domainSsoRequired: false });
    await page.goto("/sign-in?next=/widefleet/account");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page).toHaveURL(/\/widefleet\/account$/);
    await expect(page.getByText("My laptop")).toBeVisible();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await page.getByRole("button", { name: "Confirm removal" }).click();
    await expect(page.getByText("My laptop")).toHaveCount(0);
    await context.clearCookies();
    await page.goto("/sign-in");
    await page.getByRole("button", { name: "Sign in with a passkey" }).click();
    await expect(page.getByText(/Passkey sign-in did not finish/)).toBeVisible();
  } finally {
    if (server.kill()) await once(server, "exit");
    await environment.close();
  }
});
