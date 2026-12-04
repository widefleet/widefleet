import { authConfiguration, createAuthProxy } from "@platform/auth-proxy";
import type { BrowserLogin } from "@platform/auth-proxy/browser-login";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryPictures } from "../memory-pictures.fixture.ts";

const ledger = "https://ledger.apps.example.test";

const notes = "https://notes.apps.example.test";

const id = "a".repeat(43);

const configuration = authConfiguration.parse({
  organizationId: "widefleet",
  provider: {
    type: "oidc",
    issuer: "https://idp.example.test",
    label: "Company",
  },
  clientId: "app-login",
  clientSecret: "synthetic-client-secret",
  cookieSecret: Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url"),
  domain: "apps.example.test",
  redirectUrl: "https://auth.apps.example.test/oauth2/widefleet/callback",
});

// The cookies a browser keeps from a response, as one request header.
const cookies = (response: Response) =>
  response.headers
    .getSetCookie()
    .flatMap((value) => (value.includes("Max-Age=0") ? [] : [value.split(";")[0]]))
    .join("; ");

describe("browser login", () => {
  let pending: Map<string, BrowserLogin>;
  let groups: string[];

  const apps = {
    pictures: memoryPictures(),
    resolve: (hostname: string) =>
      Promise.resolve(
        [new URL(ledger).hostname, new URL(notes).hostname].includes(hostname)
          ? { revision: 0, groups }
          : null,
      ),
    fetch: (request: Request) =>
      Promise.resolve(Response.json(Object.fromEntries(request.headers))),
    browserLogins: {
      // Like the runtime's store: a login is gone once read.
      redeem: (login: string) => {
        const found = pending.get(login) ?? null;

        pending.delete(login);

        return Promise.resolve(found);
      },
    },
  };

  const proxy = createAuthProxy(configuration, apps);

  const record = async (login: Partial<BrowserLogin> = {}) => {
    pending.set(id, {
      organizationId: "widefleet",
      hostname: new URL(ledger).hostname,
      path: "/settings?tab=team#members",
      identity: {
        id: "alice",
        name: "Alice Example",
        email: "alice@example.test",
        groups: ["accounting"],
      },
      version: await sessionVersion(configuration),
      expiresAt: Date.now() + 60 * 60 * 1000,
      ...login,
    });
  };

  const open = (origin = ledger, login = id) =>
    proxy.fetch(new Request(`${origin}/oauth2/browser-login?code=${login}`));

  const visit = (cookie: string, origin = ledger) =>
    proxy.fetch(new Request(`${origin}/`, { headers: { accept: "text/html", cookie } }));

  beforeEach(() => {
    pending = new Map();
    groups = ["accounting"];
  });

  it("signs the browser in to the app and continues where the agent asked", async () => {
    await record();
    const signedIn = await open();

    expect(signedIn.status).toBe(302);
    expect(signedIn.headers.get("location")).toBe(`${ledger}/settings?tab=team#members`);

    const [cookie] = signedIn.headers.getSetCookie();

    expect(cookie).toMatch(/^__Host-platform_sso_widefleet\.browser_session=/);
    expect(cookie).toContain("Path=/;");
    expect(cookie).toContain("Secure; HttpOnly; SameSite=Lax");
    expect(cookie).not.toMatch(/domain=/i);

    const page = await visit(cookies(signedIn));

    expect(page.status).toBe(200);
    expect(await page.json()).toMatchObject({
      "x-auth-request-user": "alice",
      "x-auth-request-email": "alice@example.test",
      "x-auth-request-preferred-username": "Alice Example",
      "x-auth-request-groups": "accounting",
    });
  });

  it("never passes the session cookie to the app", async () => {
    await record();
    const page = await visit(`${cookies(await open())}; theme=dark`);

    expect(
      z
        .object({ cookie: z.string() })
        .parse(await page.json())
        .cookie.trim(),
    ).toBe("theme=dark");
  });

  it("keeps a path that starts with two slashes on the app's host", async () => {
    await record({ path: "//reports/today" });
    const signedIn = await open();

    expect(signedIn.headers.get("location")).toBe(`${ledger}//reports/today`);
  });

  it("accepts each link once", async () => {
    await record();

    expect((await open()).status).toBe(302);

    const again = await open();

    expect(again.status).toBe(400);
    expect(again.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    ["another app", { hostname: new URL(notes).hostname }],
    ["another organization", { organizationId: "other-org" }],
    ["an expired company sign-in", { expiresAt: Date.now() - 1 }],
    ["a replaced sign-in configuration", { version: "previous" }],
  ])("rejects a login for %s", async (_, login) => {
    await record(login);

    expect((await open()).status).toBe(400);
  });

  it("rejects a link without a code", async () => {
    await record();

    expect((await proxy.fetch(new Request(`${ledger}/oauth2/browser-login`))).status).toBe(400);
    expect(pending.has(id)).toBe(true);
  });

  it("refuses a person the app's access rules no longer admit", async () => {
    await record();
    groups = ["finance"];

    expect((await open()).status).toBe(403);
  });

  it("checks the app's access rules on every request", async () => {
    await record();
    const cookie = cookies(await open());

    groups = ["finance"];

    expect((await visit(cookie)).status).toBe(403);
  });

  it("does not sign the browser in to other apps", async () => {
    await record();
    const elsewhere = await visit(cookies(await open()), notes);

    expect(elsewhere.status).toBe(302);
    expect(elsewhere.headers.get("location")).toContain("/oauth2/widefleet/start");
  });

  it("ends with the person's company sign-in", async () => {
    await record({ expiresAt: Date.now() + 1_500 });
    const cookie = cookies(await open());

    expect((await visit(cookie)).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 2_000));

    const expired = await visit(cookie);

    expect(expired.status).toBe(302);
    expect(expired.headers.get("location")).toContain("/oauth2/widefleet/start");
  });

  it("serves links only where a login store is configured", async () => {
    await record();
    const { browserLogins: _, ...withoutLogins } = apps;

    expect(
      (
        await createAuthProxy(configuration, withoutLogins).fetch(
          new Request(`${ledger}/oauth2/browser-login?code=${id}`),
        )
      ).status,
    ).toBe(404);
  });
});
