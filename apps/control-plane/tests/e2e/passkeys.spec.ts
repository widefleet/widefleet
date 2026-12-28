import { createAuthProxy } from "@platform/auth-proxy";
import { memoryPictures } from "../memory-pictures.fixture.ts";
import { createHash, randomBytes } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { installationSettings } from "@platform/contracts";
import { expect, test, type Page, type CDPSession } from "@playwright/test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createRecoveryLink } from "../../src/lib/server/recovery.ts";
import { enrollCompanyUser } from "../../src/lib/server/organization.ts";
import { appCallbackUrl } from "../../src/lib/server/app-sign-in.ts";
import { appLoginClientId, registerAppLogin } from "../../src/lib/server/app-login-client.ts";
import { installation, organizationSettings } from "../../src/lib/server/schema.ts";
import { eq } from "drizzle-orm";
import {
  member,
  passkey,
  ssoProvider,
  user,
  verification,
} from "../../src/lib/server/auth-schema.ts";
import { createTestEnvironment } from "../environment.ts";

const withPortal = async (
  page: Page,
  run: (
    environment: Awaited<ReturnType<typeof createTestEnvironment>>,
    client: CDPSession,
    authenticatorId: string,
  ) => Promise<void>,
  token?: string,
) => {
  const environment = await createTestEnvironment();
  const bootstrap = join(environment.environment.PLATFORM_STATE_DIRECTORY, "bootstrap.json");

  if (token) {
    await environment.database.db
      .update(installation)
      .set({ ownerId: null, usageReporting: false });
    await environment.database.db
      .update(organizationSettings)
      .set({ settings: installationSettings.parse({}), ssoRequired: false });
    await environment.database.db.delete(ssoProvider);
    await writeFile(
      bootstrap,
      JSON.stringify({
        owner: { name: "Administrator", email: "first@example.test" },
        ownerPasskeyHash: createHash("sha256").update(token).digest("hex"),
      }),
    );
  } else {
    await environment.database.db.update(organizationSettings).set({ ssoRequired: false });
    await environment.database.db.update(ssoProvider).set({ domainVerified: true });
  }

  const server = spawn(process.execPath, ["build"], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env: {
      ...process.env,
      ...environment.environment,
      PLATFORM_BOOTSTRAP_FILE: token ? bootstrap : undefined,
      LOGIN_CODE_DELIVERY: token ? undefined : "console",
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
    const client = await page.context().newCDPSession(page);
    await client.send("WebAuthn.enable");

    const { authenticatorId } = await client.send("WebAuthn.addVirtualAuthenticator", {
      options: {
        protocol: "ctap2",
        transport: "internal",
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });

    await run(environment, client, authenticatorId);
  } finally {
    if (server.kill()) await once(server, "exit");
    await environment.close();
  }
};

test("offer passkeys through browser autofill and respect account access", async ({
  context,
  page,
}) => {
  await withPortal(page, async (environment, client, authenticatorId) => {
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
    await page.goto("/widefleet/account");
    await page.getByRole("button", { name: "Add passkey" }).click();
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByLabel("Passkey name").fill("My laptop");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByText("My laptop")).toBeVisible();
    await context.clearCookies();

    const requests: string[] = [];
    page.on("request", (request) => {
      const path = new URL(request.url()).pathname;

      if (path.endsWith("generate-authenticate-options") || path.includes("send-verification-otp"))
        requests.push(path);
    });

    await page.addInitScript(() => {
      const get = navigator.credentials.get.bind(navigator.credentials);
      navigator.credentials.get = (options) => {
        if (location.search.includes("device") && options?.mediation === "conditional")
          return Promise.reject(new DOMException("Cancelled", "NotAllowedError"));

        return get(options);
      };
    });
    const options = page.waitForResponse("**/api/auth/passkey/generate-authenticate-options");
    await page.goto("/sign-in?next=/device");
    await options;
    const email = page.getByLabel("Email", { exact: true });
    await expect(email).toHaveAttribute("autocomplete", "username webauthn");
    await expect(email).toBeFocused();
    await expect(page.getByRole("button", { name: "Continue with email" })).toBeEnabled();
    await expect(page.getByText(/Passkey sign-in did not finish/)).toHaveCount(0);
    expect(requests).toEqual(["/api/auth/passkey/generate-authenticate-options"]);

    await expect(page.getByRole("button", { name: "Use a passkey" })).toBeVisible();

    // A discoverable credential works in a browser with no login history.
    await page.goto("/sign-in?next=%2Fwidefleet%2Faccount");
    await expect(page.getByText("My laptop")).toBeVisible();
    expect(requests).toHaveLength(2);

    await context.clearCookies();
    await environment.database.db
      .update(organizationSettings)
      .set({ ssoRequired: true, domainSsoRequired: true });
    await page.goto("/sign-in?organization=widefleet");
    await expect(page.getByRole("button", { name: "Use a passkey" })).toHaveCount(0);
    await page.goto("/sign-in");
    await expect(page.getByText("Your organization requires company sign-in.")).toBeVisible();
    await environment.database.db
      .update(organizationSettings)
      .set({ ssoRequired: false, domainSsoRequired: false });
    // A browser without conditional mediation can still use the standard picker.
    await page.addInitScript(() => {
      if (location.search.includes("next=/widefleet/account"))
        Object.defineProperty(PublicKeyCredential, "isConditionalMediationAvailable", {
          value: async () => false,
        });
    });
    await page.goto("/sign-in?next=/widefleet/account");
    await page.getByRole("button", { name: "Use a passkey" }).click();
    await expect(page).toHaveURL(/\/widefleet\/account$/);
    await expect(page.getByText("My laptop")).toBeVisible();
    await page.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(page.getByText("Make sure you can sign in without this passkey.")).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByText("My laptop")).toBeVisible();

    // Leave the native picker pending after logout until the user chooses a key.
    await client.send("WebAuthn.setAutomaticPresenceSimulation", {
      authenticatorId,
      enabled: false,
    });
    const afterLogout = page.waitForResponse("**/api/auth/passkey/generate-authenticate-options");
    await page.getByRole("button", { name: /^Account:/ }).click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await afterLogout;
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(email).toBeFocused();
    await expect(email).toBeEditable();
    await expect(page.getByRole("button", { name: "Use a passkey" })).toHaveCount(0);
    await page.goto("about:blank");
    await client.send("WebAuthn.setAutomaticPresenceSimulation", {
      authenticatorId,
      enabled: true,
    });
    requests.length = 0;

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
  });
});

test("recover a lost passkey and retry a cancelled native sign-in", async ({ page, context }) => {
  const token = randomBytes(32).toString("hex");
  await withPortal(
    page,
    async ({ auth, configuration, database }, client, authenticatorId) => {
      await page.goto("/setup/passkey#token=" + token);
      await page.getByRole("button", { name: "Create passkey" }).click();
      await expect(page).toHaveURL(/\/widefleet$/);

      await context.clearCookies();
      await client.send("WebAuthn.clearCredentials", { authenticatorId });

      const recovery = await createRecoveryLink(
        auth,
        database.db,
        configuration,
        "first@example.test",
      );

      await page.goto(recovery);
      const add = page.getByRole("button", { name: "Create new passkey" });
      await expect(add).toBeEnabled();
      expect((await page.request.get("/api/auth/passkey/list-user-passkeys")).status()).toBe(403);
      await add.click();
      await expect(page).toHaveURL(/\/widefleet$/);
      expect(await database.db.select().from(passkey)).toHaveLength(2);

      await context.clearCookies();
      await page.addInitScript(() => {
        const get = navigator.credentials.get.bind(navigator.credentials);
        navigator.credentials.get = () => {
          navigator.credentials.get = get;

          return Promise.reject(new DOMException("Cancelled", "NotAllowedError"));
        };
      });
      const prompt = page.waitForResponse("**/api/auth/passkey/generate-authenticate-options");
      await page.goto("/sign-in?next=/widefleet/account");
      await prompt;
      await page.getByRole("button", { name: "Use a passkey" }).click();
      await expect(page).toHaveURL(/\/widefleet\/account$/);
      await expect(page.getByRole("heading", { name: "Passkeys" })).toBeVisible();
    },
    token,
  );
});

test("only a successful owner registration consumes the setup link", async ({ page, context }) => {
  const token = randomBytes(32).toString("hex");
  await withPortal(
    page,
    async ({ database }) => {
      const link = "/setup/passkey#token=" + token;

      const options = (key: string) =>
        page.request.get("/api/auth/passkey/generate-register-options", {
          headers: { "x-widefleet-setup": key },
        });

      const [linkRecord] = (await database.db.select().from(verification)).filter((row) =>
        row.identifier.startsWith("owner-passkey:"),
      );

      if (!linkRecord) throw new Error("Missing owner setup link");
      expect(linkRecord.expiresAt.toISOString()).toBe("9999-12-31T23:59:59.000Z");
      expect((await options("0".repeat(64))).status()).toBe(401);
      expect((await options(token)).status()).toBe(200);
      await page.goto("/setup/passkey");
      await expect(page.getByRole("alert")).toContainText("Open the full setup link");
      await page.goto(link);
      const button = page.getByRole("button", { name: "Create passkey" });
      await expect(button).toBeEnabled();
      await expect(page).toHaveURL(/\/setup\/passkey$/);
      await page.evaluate(() => {
        navigator.credentials.create = () =>
          Promise.reject(new DOMException("Cancelled", "NotAllowedError"));
      });
      await button.click();
      await expect(page.getByRole("alert")).toContainText("Passkey setup did not finish");
      await page.goto("about:blank");
      await page.goto(link);
      await button.click();
      await expect(page).toHaveURL(/\/widefleet$/);
      const [state] = await database.db.select().from(installation);

      const owner = (await database.db.select().from(user)).find(
        (person) => person.id === state?.ownerId,
      );

      expect(owner).toMatchObject({ email: "first@example.test", emailVerified: false });
      expect(
        (await database.db.select().from(verification)).some(
          (row) => row.identifier === linkRecord.identifier,
        ),
      ).toBe(false);
      expect((await options(token)).status()).toBe(403);
      expect((await page.request.get("/api/auth/passkey/generate-register-options")).status()).toBe(
        200,
      );
      await context.clearCookies({ name: /session_token/ });
      await page.goto(link);
      await button.click();
      await expect(page.getByRole("alert")).toContainText("invalid or already used");
      await page.goto("/sign-in?next=/widefleet/account");
      await expect(page.getByLabel("Email", { exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(/\/widefleet\/account$/);

      await page.getByRole("button", { name: /^Account:/ }).click();
      await page.getByRole("menuitem", { name: "Sign out" }).click();
      const retry = page.getByRole("button", { name: "Use a passkey" });
      await expect(retry).toBeEnabled();
      await retry.click();
      await expect(page).toHaveURL(/\/widefleet$/);
    },
    token,
  );
});

test("return to passkey sign-in after removing company SSO without email codes", async ({
  page,
  context,
}) => {
  const token = randomBytes(32).toString("hex");
  await withPortal(
    page,
    async ({ environment }) => {
      await page.goto("/setup/passkey#token=" + token);
      await page.getByRole("button", { name: "Create passkey" }).click();
      await expect(page).toHaveURL(/\/widefleet$/);
      await page.goto("/widefleet/settings/company-sign-in");
      const status = page.getByText("Widefleet app sign-in is active.");
      await expect(status).toBeVisible();

      await page.getByRole("link", { name: "Set up company SSO" }).click();
      await page.getByRole("button", { name: /^Microsoft Entra/ }).click();
      await page.getByRole("button", { name: "Continue", exact: true }).click();
      await page.getByLabel("Company email domain").fill("example.test");
      await page
        .getByLabel("Issuer URL")
        .fill(`${environment.ENTRA_AUTHORITY}/${environment.ENTRA_TENANT_ID}/v2.0`);
      await page.getByLabel("Client ID", { exact: true }).fill(environment.ENTRA_CLIENT_ID);
      await page.getByLabel("Client secret", { exact: true }).fill(environment.ENTRA_CLIENT_SECRET);
      await page.getByRole("button", { name: "Save and continue" }).click();
      await page.getByRole("link", { name: "Manage connection" }).click();

      await page.getByText("Remove this connection", { exact: true }).click();
      await page.getByRole("button", { name: "Remove company SSO", exact: true }).click();
      await expect(status).toBeVisible();
      await context.clearCookies();
      await page.goto("/sign-in?next=/widefleet/account");
      await expect(page).toHaveURL(/\/widefleet\/account$/);
    },
    token,
  );
});

test("open an app after passkey setup without email delivery or console codes", async ({
  page,
}) => {
  const token = randomBytes(32).toString("hex");
  await withPortal(
    page,
    async ({ authControl, database }) => {
      await page.goto("/setup/passkey#token=" + token);
      await page.getByRole("button", { name: "Create passkey" }).click();
      await expect(page).toHaveURL(/\/widefleet$/);

      const configuration = authControl.read().configuration;

      if (!configuration) throw new Error("Missing app sign-in configuration");
      const [state] = await database.db.select().from(installation);
      const app = "https://notes.apps.localhost/";

      const proxy = createAuthProxy(configuration, {
        pictures: memoryPictures(),
        resolve: async (hostname) => ({
          revision: 0,
          groups: hostname === "notes.apps.localhost" ? [] : ["private"],
        }),
        fetch: async (request, caller) =>
          Response.json({
            subject: caller.subject,
            email: request.headers.get("x-auth-request-email"),
          }),
      });

      const cookies = (response: Response) =>
        response.headers
          .getSetCookie()
          .filter((value) => !value.includes("Max-Age=0"))
          .map((value) => value.split(";")[0])
          .join("; ");

      const start = new URL("start", configuration.redirectUrl);
      start.searchParams.set("rd", app);
      const started = await proxy.fetch(new Request(start));
      const authorize = started.headers.get("location");

      if (!authorize) throw new Error("Missing authorization URL");
      const approved = await page.request.get(authorize, { maxRedirects: 0 });
      const callback = approved.headers()["location"];

      if (!callback?.startsWith(configuration.redirectUrl + "?"))
        throw new Error("Missing app callback");

      const completed = await proxy.fetch(
        new Request(callback, { headers: { cookie: cookies(started) } }),
      );

      expect(completed.headers.get("location")).toBe(app);
      const headers = { cookie: cookies(completed), "x-auth-request-email": "forged@example.test" };
      const opened = await proxy.fetch(new Request(app, { headers }));
      expect(await opened.json()).toEqual({ subject: state?.ownerId, email: null });
      expect(
        (await proxy.fetch(new Request("https://private.apps.localhost/", { headers }))).status,
      ).toBe(403);
    },
    token,
  );
});
