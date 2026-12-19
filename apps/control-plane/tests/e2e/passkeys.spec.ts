import { expect, test } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { enrollCompanyUser } from "../../src/lib/server/organization.ts";
import { appCallbackUrl } from "../../src/lib/server/app-sign-in.ts";
import { appLoginClientId, registerAppLogin } from "../../src/lib/server/app-login-client.ts";
import { organizationSettings } from "../../src/lib/server/schema.ts";
import { eq } from "drizzle-orm";
import { member, passkey, ssoProvider } from "../../src/lib/server/auth-schema.ts";
import { createTestEnvironment } from "../environment.ts";

test("offer the last used passkey without a click and protect the only sign-in method", async ({
  context,
  page,
}) => {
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
    const { database, configuration, encryption, users } = environment;

    const person = users.createUser({
      name: "Test member",
      email: "member@example.test",
      emailVerified: true,
    });

    await users.saveUser(person);
    await enrollCompanyUser(database.db, person.id);
    const login = await users.login({ userId: person.id });
    await context.addCookies(
      login.cookies.map((cookie) => ({
        ...cookie,
        domain: "localhost",
        sameSite: "Lax",
        secure: false,
      })),
    );
    await context.addCookies([
      {
        name: "platform.last_used_login_method",
        value: "email-otp",
        url: configuration.PLATFORM_URL,
      },
    ]);
    await page.goto("/widefleet/account");
    await page.getByRole("button", { name: "Add passkey" }).click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByLabel("Passkey name").fill("My laptop");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("My laptop")).toBeVisible();
    expect(await database.db.select({ rpId: passkey.rpId }).from(passkey)).toEqual([
      { rpId: "localhost" },
    ]);
    await context.clearCookies({ name: /session_token/ });

    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;

      if (path.endsWith("generate-authenticate-options") || path.includes("send-verification-otp"))
        requests.push(path);
    });
    await page.addInitScript(() => {
      if (location.search.includes("device")) {
        Object.defineProperty(navigator.credentials, "get", {
          value: () => Promise.reject(new DOMException("Cancelled", "NotAllowedError")),
        });
      }
    });
    const options = page.waitForResponse("**/api/auth/passkey/generate-authenticate-options");
    await page.goto("/sign-in?next=/device&email=member%40example.test");
    await options;
    await expect(page.getByRole("button", { name: /Sign in with a passkey/ })).toBeEnabled();
    await expect(page.getByText(/Passkey sign-in did not finish/)).toHaveCount(0);
    expect(requests).toEqual(["/api/auth/passkey/generate-authenticate-options"]);

    await page.goto("/sign-in?next=%2Fwidefleet%2Faccount");
    await expect(page.getByText("My laptop")).toBeVisible();
    expect(requests).toHaveLength(2);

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
    await expect(page.getByText(/Add another passkey before removing/)).toBeVisible();
    await expect(page.getByText("My laptop")).toBeVisible();

    requests.length = 0;
    await page.getByRole("button", { name: /^Account:/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(page.getByRole("button", { name: /Sign in with a passkey/ })).toContainText(
      "Last used",
    );
    expect(requests).toEqual([]);

    // An app sign-in must return to the requesting app, not the portal.
    await registerAppLogin(database.db, configuration, encryption, "widefleet");
    const callback = appCallbackUrl(configuration, "widefleet");
    await page.route(callback + "**", (route) =>
      route.fulfill({ contentType: "text/html", body: "App callback" }),
    );
    await context.clearCookies({ name: /session_token/ });

    const query = new URLSearchParams({
      response_type: "code",
      client_id: appLoginClientId("widefleet"),
      redirect_uri: callback,
      scope: "openid profile email offline_access",
      state: "app-login",
      code_challenge: "zMTu4U_d3LvcnIJF0MLJksW3cZ-uah6k4pEKpX9Ay6s",
      code_challenge_method: "S256",
    });

    await page.goto("/api/auth/oauth2/authorize?" + query);
    await expect(page.getByText("App callback")).toBeVisible();
    const destination = new URL(page.url());
    expect(destination.searchParams.get("state")).toBe("app-login");
    expect(destination.searchParams.get("code")).toBeTruthy();
    expect(requests).toEqual(["/api/auth/passkey/generate-authenticate-options"]);

    await context.clearCookies({ name: /session_token/ });
    await database.db.delete(member).where(eq(member.userId, person.id));
    const denied = page.waitForResponse("**/api/auth/passkey/verify-authentication");
    await page.goto("/sign-in");
    expect((await denied).status()).toBe(403);
    expect((await context.cookies()).some(({ name }) => name.endsWith(".session_token"))).toBe(
      false,
    );
  } finally {
    if (server.kill()) await once(server, "exit");
    await environment.close();
  }
});
