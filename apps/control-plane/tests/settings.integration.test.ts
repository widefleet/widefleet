import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import {
  initializeRuntime,
  prepareInstallation,
} from "../src/lib/server/runtime-initialization.ts";
import { fileURLToPath } from "node:url";
import { eq, sql } from "drizzle-orm";
import { sessionVersion } from "@platform/auth-proxy/configuration";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { editableSettings } from "./settings-input.ts";
import { installationSettings, settingsInput } from "@platform/contracts";
import { createAuthentication } from "../src/lib/server/auth.ts";
import { account, member, session, user, ssoProvider } from "../src/lib/server/auth-schema.ts";
import { agents, installation, organizationSettings } from "../src/lib/server/schema.ts";
import {
  createInstallationOwner,
  installationId,
  readInstallation,
  readOrganizationSettings,
} from "../src/lib/server/installation-store.ts";
import { createRecoveryLink } from "../src/lib/server/recovery.ts";
import { createIdentityService } from "../src/lib/server/identity.ts";
import {
  createTestEnvironment,
  organizationCredential,
  linkCompanyAccount,
} from "./environment.ts";
import { createSettingsService } from "../src/lib/server/settings.ts";
import type { AppSignIn } from "../src/lib/server/app-sign-in.ts";
import { createInstalledAppSignIn } from "../src/lib/server/app-sign-in-installed.ts";
import { createIdentityProvider } from "./edge/auth-proxy-idp.ts";

describe("Platform setup and managed settings", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  beforeAll(async () => {
    environment = await createTestEnvironment();
    await environment.database.db.update(ssoProvider).set({ domainVerified: true });
    await environment.settings.publish();
  });
  afterAll(async () => {
    await environment.close();
  });

  const principal = () => ({
    ...environment.owner,
    application: { ...environment.application, admin: true },
    role: "owner" as const,
    admin: true,
    creator: true,
  });

  const input = async () => editableSettings(await environment.settings.read(principal()));

  it("claims first-administrator setup once without creating password credentials", async () => {
    await environment.database.db
      .update(installation)
      .set({ ownerId: null })
      .where(eq(installation.id, installationId));

    const attempts = await Promise.allSettled(
      ["first", "second"].map((name) =>
        createInstallationOwner(environment.database.db, {
          name,
          email: `${name}@example.test`,
        }),
      ),
    );

    expect(attempts.filter((attempt) => attempt.status === "fulfilled")).toHaveLength(1);
    const winner = attempts.find((attempt) => attempt.status === "fulfilled");

    if (!winner || winner.status !== "fulfilled") throw new Error("Expected a setup owner");
    await environment.database.db.delete(user).where(eq(user.id, environment.owner.id));
    environment.owner = winner.value;
    const roles = await environment.database.db.select().from(member);
    expect(roles).toEqual([expect.objectContaining({ userId: winner.value.id, role: "owner" })]);

    expect(
      await environment.database.db
        .select()
        .from(account)
        .where(eq(account.userId, winner.value.id)),
    ).toEqual([]);
    expect(
      (await environment.database.db.select().from(user).where(eq(user.id, winner.value.id)))[0]
        ?.emailVerified,
    ).toBe(false);
  });

  it("encrypts entered credentials and never returns them in settings", async () => {
    const current = await input();

    if (!current.sso) throw new Error("Expected configured identity");
    current.sso.oidcConfig.clientSecret = "private-management-secret";

    const result = await environment.settings.update(
      principal(),
      { ...current, acknowledgeRestart: false },
      true,
      await organizationCredential(environment, principal()),
    );

    expect(JSON.stringify(result)).not.toContain("private-management-secret");
    expect(result.sso?.oidcConfig).not.toHaveProperty("clientSecret");

    const [stored] = await environment.database.db
      .select()
      .from(ssoProvider)
      .where(eq(ssoProvider.organizationId, "widefleet"));

    expect(stored?.oidcConfig).not.toContain("private-management-secret");
    expect((await environment.settings.resolve()).identity?.management.clientSecret).toBe(
      "private-management-secret",
    );
    expect(() =>
      installationSettings.parse({ ...result.settings, identity: current.sso }),
    ).toThrow();
  });

  it("preserves the native secret on export/import and publishes one registration to apps", async () => {
    const current = await input();
    expect(current.sso?.oidcConfig.clientSecret).toBeUndefined();
    await environment.settings.update(
      principal(),
      { ...current, acknowledgeRestart: false },
      true,
      await organizationCredential(environment, principal()),
    );
    expect((await environment.settings.resolve()).identity?.management.clientSecret).toBe(
      "private-management-secret",
    );
    expect(environment.authControl.read().configuration?.clientSecret).toBe(
      "private-management-secret",
    );
    expect(environment.authControl.read().configuration?.clientId).toBe(
      current.sso?.oidcConfig.clientId,
    );
    expect(environment.authControl.read().mcpLogin).toMatchObject({
      origin: "https://mcp.apps.localhost",
      platformUrl: "http://localhost:25430",
    });
    const [saved] = await environment.database.db.select().from(organizationSettings);
    expect(saved?.settings).not.toHaveProperty("identity");
    expect(saved?.settings).not.toHaveProperty("sso");
    expect(saved?.directorySecret).toBeNull();
  });

  it("enforces administrator access and browser read-only while allowing API changes", async () => {
    const viewer = {
      ...principal(),
      role: "member" as const,
      admin: false,
      application: { ...environment.application, admin: false },
    };

    await expect(environment.settings.read(viewer)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await environment.settings.setExternalManagement(principal(), true);
    await expect(environment.settings.setBrowserWorkers(viewer, true, false)).rejects.toMatchObject(
      { code: "FORBIDDEN" },
    );
    await expect(
      environment.settings.setBrowserWorkers(principal(), true, true),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const current = await input();
    await expect(
      environment.settings.update(
        principal(),
        { ...current, acknowledgeRestart: false },
        true,
        await organizationCredential(environment, principal()),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      environment.settings.update(
        principal(),
        { ...current, acknowledgeRestart: false },
        false,
        await organizationCredential(environment, principal()),
      ),
    ).resolves.toMatchObject({ settings: { externallyManaged: true } });
    await environment.settings.setExternalManagement(principal(), false);
  });

  it("applies client changes without restarting the auth proxy", async () => {
    const current = await input();

    if (!current.sso) throw new Error("Expected configured identity");
    current.sso.oidcConfig.clientSecret = "rotated-app-secret";
    current.sso.oidcConfig.clientId = "replacement-app-client";
    expect(await environment.settings.plan(principal(), current)).toMatchObject({
      restartRequired: false,
    });
    await environment.settings.update(
      principal(),
      { ...current, acknowledgeRestart: false },
      true,
      await organizationCredential(environment, principal()),
    );
    expect((await input()).sso?.oidcConfig.clientId).toBe("replacement-app-client");

    const bundle = environment.authControl.read();

    expect(bundle.configuration?.clientId).toBe("replacement-app-client");
    expect(bundle.configuration?.clientSecret).toBe("rotated-app-secret");
  });

  it("publishes and revokes the organization browser worker permission", async () => {
    await environment.settings.setBrowserWorkers(principal(), true, true);
    expect(environment.authControl.read().configuration?.allowBrowserWorkers).toBe(true);

    const current = await input();
    await environment.settings.update(
      principal(),
      { ...current, allowBrowserWorkers: undefined, acknowledgeRestart: false },
      false,
      await organizationCredential(environment, principal()),
    );
    expect(environment.authControl.read().configuration?.allowBrowserWorkers).toBe(true);
    await environment.settings.setBrowserWorkers(principal(), false, true);
    expect(environment.authControl.read().configuration).not.toHaveProperty("allowBrowserWorkers");
  });

  it("reports a saved disable that has not reached the runtime and permits retry", async () => {
    await environment.settings.setBrowserWorkers(principal(), true, true);
    environment.authControl.available(false);

    try {
      const saved = await environment.settings.setBrowserWorkers(principal(), false, true);
      expect(saved.settings.allowBrowserWorkers).toBe(false);
      expect(saved.error).toBeTruthy();
      expect(saved.activation.state).not.toBe("active");
      expect(environment.authControl.read().configuration?.allowBrowserWorkers).toBe(true);
    } finally {
      environment.authControl.available(true);
    }

    const retried = await environment.settings.setBrowserWorkers(principal(), false, true);
    expect(retried.error).toBeNull();
    expect(retried.activation.state).toBe("active");
    expect(environment.authControl.read().configuration).not.toHaveProperty("allowBrowserWorkers");
  });

  it("publishes embedding origins and keeps them when a settings file omits them", async () => {
    const update = async (embeddingOrigins?: string[]) => {
      const { embeddingOrigins: _, ...current } = await input();

      return environment.settings.update(
        principal(),
        { ...current, embeddingOrigins, acknowledgeRestart: false },
        true,
        await organizationCredential(environment, principal()),
      );
    };

    await expect(
      update(["https://teams.example.test", "https://*.Host.example.test"]),
    ).resolves.toMatchObject({
      settings: {
        embeddingOrigins: ["https://teams.example.test", "https://*.host.example.test"],
      },
    });
    expect(environment.authControl.read().configuration?.embeddingOrigins).toEqual([
      "https://teams.example.test",
      "https://*.host.example.test",
    ]);

    await update();
    expect(environment.authControl.read().configuration?.embeddingOrigins).toHaveLength(2);

    await expect(update(["http://teams.example.test"])).rejects.toThrow();

    await update([]);
    expect(environment.authControl.read().configuration).not.toHaveProperty("embeddingOrigins");
    expect((await input()).embeddingOrigins).toEqual([]);
  });

  it("publishes the connected Entra directory with the sign-in configuration for apps", async () => {
    const update = async (directory: { clientId: string; clientSecret: string } | null) => {
      const { directoryFields: _, ...current } = await input();

      return environment.settings.update(
        principal(),
        {
          ...current,
          directory,
          directoryFields: [{ name: "personnelNumber", source: "employeeId" }],
          acknowledgeRestart: false,
        },
        true,
        await organizationCredential(environment, principal()),
      );
    };

    const before = environment.authControl.read().configuration;
    await update({ clientId: "directory-client", clientSecret: "directory-secret" });
    const after = environment.authControl.read().configuration;

    // Connecting the directory keeps people signed in to apps.
    expect(before && after && (await sessionVersion(after))).toBe(
      before && (await sessionVersion(before)),
    );
    expect(environment.authControl.read().configuration?.directory).toEqual({
      source: "entra",
      clientId: "directory-client",
      clientSecret: "directory-secret",
      fields: [{ name: "personnelNumber", source: "employeeId" }],
    });

    // Without a connection, apps learn from the provider that they cannot list people.
    await update(null);
    expect(environment.authControl.read().configuration).not.toHaveProperty("directory");
  });

  it("publishes a connected Google Workspace directory with the access its administrator granted", async () => {
    const db = environment.database.db;
    const organizationId = environment.application.organizationId;
    const [provider] = await db.select().from(ssoProvider);
    const [stored] = await db.select().from(organizationSettings);

    // The fixture's provider becomes Google Workspace, with a connected directory client.
    await db
      .update(ssoProvider)
      .set({ appIdentityType: "google", issuer: "https://accounts.google.com" });

    const connect = async (grant: boolean) => {
      await db.update(organizationSettings).set({
        settings: {
          ...installationSettings.parse(stored?.settings ?? {}),
          directory: { clientId: "google-directory" },
          directoryFields: [{ name: "personnelNumber", source: "externalIds.organization" }],
        },
        directorySecret: await environment.encryption.encrypt(
          { kind: "directory-client-secret", organizationId },
          "google-directory-secret",
        ),
        directoryGrant: grant
          ? await environment.encryption.encrypt(
              { kind: "directory-grant", organizationId },
              JSON.stringify({
                refreshToken: "admin-refresh",
                account: "admin@example.test",
                customerId: "C0123",
              }),
            )
          : null,
      });
      await environment.settings.publish(organizationId);

      return environment.authControl.read().configuration?.directory;
    };

    try {
      // Until an administrator grants access, apps learn that the directory is not connected.
      expect(await connect(false)).toBeUndefined();
      expect(await connect(true)).toEqual({
        source: "google",
        clientId: "google-directory",
        clientSecret: "google-directory-secret",
        refreshToken: "admin-refresh",
        account: "admin@example.test",
        customerId: "C0123",
        fields: [{ name: "personnelNumber", source: "externalIds.organization" }],
      });
    } finally {
      await db
        .update(ssoProvider)
        .set({ appIdentityType: provider?.appIdentityType, issuer: provider?.issuer });
      await db.update(organizationSettings).set({
        settings: stored?.settings,
        directorySecret: stored?.directorySecret ?? null,
        directoryGrant: null,
      });
      await environment.settings.publish(organizationId);
    }
  });

  it("keeps directory person fields when a settings file omits them and hands them to the directory", async () => {
    const update = async (directoryFields?: { name: string; source: string }[]) => {
      const { directoryFields: _, ...current } = await input();

      return environment.settings.update(
        principal(),
        { ...current, directoryFields, acknowledgeRestart: false },
        true,
        await organizationCredential(environment, principal()),
      );
    };

    const fields = [
      { name: "personnelNumber", source: "employeeId" },
      { name: "costCenter", source: "employeeOrgData.costCenter" },
      { name: "badge", source: "extension_0123456789abcdef0123456789abcdef_badgeNumber" },
    ];

    await expect(update(fields)).resolves.toMatchObject({ settings: { directoryFields: fields } });
    await update();
    expect((await input()).directoryFields).toEqual(fields);

    for (const invalid of [
      [{ name: "personnel number", source: "employeeId" }],
      [{ name: "personnelNumber", source: "https://graph.microsoft.com" }],
      [
        { name: "same", source: "employeeId" },
        { name: "same", source: "jobTitle" },
      ],
    ])
      await expect(update(invalid)).rejects.toThrow();

    await update([]);
    expect((await input()).directoryFields).toEqual([]);
  });

  it("reads installed status without publishing and reports unavailable or unapplied settings", async () => {
    const current = await input();
    const before = environment.authControl.read().publications;
    await environment.settings.resolve();
    await environment.settings.read(principal());
    expect(environment.authControl.read().publications).toBe(before);

    if (!current.sso) throw new Error("Expected configured identity");
    current.sso.oidcConfig.clientId = "not-yet-installed-client";
    environment.authControl.available(false);

    try {
      expect((await environment.settings.read(principal())).activation.state).toBe("failed");
      expect(
        (
          await environment.settings.update(
            principal(),
            { ...current, acknowledgeRestart: false },
            true,
            await organizationCredential(environment, principal()),
          )
        ).error,
      ).toBe("App sign-in could not be prepared");
    } finally {
      environment.authControl.available(true);
    }

    expect((await environment.settings.read(principal())).activation.state).toBe("failed");
    expect(environment.authControl.read().publications).toBe(before);
    await environment.settings.update(
      principal(),
      { ...current, acknowledgeRestart: false },
      true,
      await organizationCredential(environment, principal()),
    );
    expect((await environment.settings.read(principal())).activation.state).toBe("active");
  });

  it("orders overlapping saves from separate hosted request instances", async () => {
    const current = await input();

    if (!current.sso) throw new Error("Expected configured identity");
    const gate = new EventEmitter();
    const paused = once(gate, "paused");
    const published: { clientId: string; secret: string }[] = [];

    const signIn = {
      callbackUrl: "https://auth.apps.localhost/oauth2/widefleet/callback",
      revoke: async () => {
        throw new Error("Configured sign-in must not be revoked");
      },
      plan: () => Promise.resolve({ restartRequired: false, message: "Fixture" }),
      status: () =>
        Promise.resolve({
          revision: published.at(-1)?.clientId ?? "",
          state: "active",
          message: "Fixture",
        }),
      revision: (identity) => Promise.resolve(identity.management.clientId),
      verifyCliLogin: () => Promise.resolve(null),
      verifyManagement: () => Promise.resolve(null),
      verifyDirectory: () => Promise.resolve(null),
      mcpConnections: () => Promise.resolve([]),
      disconnectMcp: () => Promise.resolve(false),
      publish: async (identity, secret) => {
        if (identity.management.clientId === "older-client") {
          const resumed = once(gate, "resume");
          gate.emit("paused");
          await resumed;
        }

        published.push({ clientId: identity.management.clientId, secret });

        return identity.management.clientId;
      },
    } satisfies AppSignIn;

    const service = () =>
      createSettingsService(
        environment.configuration,
        environment.database.db,
        environment.encryption,
        () => signIn,
      );

    const change = (clientId: string, secret: string) =>
      settingsInput.parse({
        ...current,
        sso: {
          ...current.sso,
          oidcConfig: { ...current.sso?.oidcConfig, clientId, clientSecret: secret },
        },
      });

    const older = service().initialize(
      change("older-client", "older-secret"),
      "widefleet",
      await organizationCredential(environment, principal()),
    );

    await paused;

    const newer = service().initialize(
      change("newer-client", "newer-secret"),
      "widefleet",
      await organizationCredential(environment, principal()),
    );

    try {
      // Wait until the second request has either reached the database lock or
      // published out of order. Avoid relying on an arbitrary scheduling delay.
      await vi.waitFor(async () => {
        const blocked = await environment.database.db.execute(sql`
          select 1 from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock'
        `);

        expect(
          blocked.rows.length > 0 || published.some(({ clientId }) => clientId === "newer-client"),
        ).toBe(true);
      });
    } finally {
      gate.emit("resume");
      await Promise.all([older, newer]);
    }

    expect(published).toEqual([
      { clientId: "older-client", secret: "older-secret" },
      { clientId: "newer-client", secret: "newer-secret" },
    ]);
    expect((await environment.settings.resolve()).identity?.management.clientId).toBe(
      "newer-client",
    );
  });

  it("shows waiting when the saved provider still needs verification", async () => {
    await environment.database.db.update(ssoProvider).set({ domainVerified: false });

    try {
      expect((await environment.settings.read(principal())).activation).toMatchObject({
        state: "waiting",
        revision: "",
      });
    } finally {
      await environment.database.db.update(ssoProvider).set({ domainVerified: true });
    }
  });

  // More saves than pool connections: each settles instead of waiting for a connection that a
  // waiting save holds. One save runs at a time and the others are rejected.
  it("settles concurrent native saves one at a time without exhausting the pool", async () => {
    const saved = await input();
    const credential = await organizationCredential(environment, principal());

    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        environment.settings.update(
          principal(),
          { ...saved, acknowledgeRestart: false },
          false,
          credential,
        ),
      ),
    );

    expect(results.some((result) => result.status === "fulfilled")).toBe(true);

    for (const result of results)
      if (result.status === "rejected")
        expect(result.reason).toMatchObject({
          message: "Another SSO change is still in progress. Try again shortly.",
        });
    expect((await environment.settings.read(principal())).sso).toMatchObject(saved.sso ?? {});
  });

  it("lets a second settings read finish while an earlier read is still preparing its app status", async () => {
    const gate = new EventEmitter();
    const entered = once(gate, "entered");
    let reads = 0;

    const signIn: AppSignIn = {
      callbackUrl: "https://auth.apps.localhost/oauth2/widefleet/callback",
      revoke: async () => {
        throw new Error("A read must not revoke sign-in");
      },
      plan: () => Promise.resolve({ restartRequired: false, message: "Fixture" }),
      publish: () => {
        throw new Error("A read must not publish");
      },
      revision: async () => {
        if (reads++ === 0) {
          const resumed = once(gate, "resume");
          gate.emit("entered");
          await resumed;
        }

        return "fixture-revision";
      },
      status: (revision) => Promise.resolve({ revision, state: "active", message: "Fixture" }),
      verifyCliLogin: () => Promise.resolve(null),
      verifyManagement: () => Promise.resolve(null),
      verifyDirectory: () => Promise.resolve(null),
      mcpConnections: () => Promise.resolve([]),
      disconnectMcp: () => Promise.resolve(false),
    };

    const service = createSettingsService(
      environment.configuration,
      environment.database.db,
      environment.encryption,
      () => signIn,
    );

    const first = service.inspect();
    await entered;
    let completed = false;

    const second = service.inspect().then((view) => {
      completed = true;

      return view;
    });

    try {
      await vi.waitFor(() => expect(completed).toBe(true));
    } finally {
      gate.emit("resume");
      await Promise.all([first, second]);
    }

    expect((await second).activation.state).toBe("active");
  });

  it("compares app status with each reader's own expected revision", async () => {
    const current = await input();

    if (!current.sso) throw new Error("Expected configured identity");
    let installed = "";

    const service = createInstalledAppSignIn(
      environment.configuration,
      Buffer.alloc(32, 1).toString("base64url"),
      (_path, method) => {
        expect(method).toBe("GET");

        return Promise.resolve(
          Response.json({ revision: installed, state: "active", message: "Fixture" }),
        );
      },
      "immediate",
    );

    const resolved = await environment.settings.resolve();

    if (!resolved.identity) throw new Error("Missing published identity");
    const original = await service.revision(resolved.identity, "original-secret");
    const changed = await service.revision(resolved.identity, "changed-secret");
    installed = changed;
    const [older, newer] = await Promise.all([service.status(original), service.status(changed)]);
    expect(older).toMatchObject({ revision: original, state: "failed" });
    expect(newer).toMatchObject({ revision: changed, state: "active" });
  });

  it("renews active normal sessions after the refresh interval", async () => {
    const auth = createAuthentication(environment.configuration, environment.database.db);
    const loggedIn = await environment.users.login({ userId: environment.owner.id });
    const headers = new Headers(loggedIn.headers);
    const current = await auth.api.getSession({ headers });

    if (!current) throw new Error("Expected owner session");
    const previousExpiry = new Date(Date.now() + 7 * 60 * 60 * 1000);
    await environment.database.db
      .update(session)
      .set({ expiresAt: previousExpiry })
      .where(eq(session.id, current.session.id));

    const refreshed = await auth.api.getSession({ headers });
    expect(refreshed?.session.recovery).toBe(false);
    expect(refreshed?.session.expiresAt.getTime()).toBeGreaterThan(previousExpiry.getTime());

    const [stored] = await environment.database.db
      .select()
      .from(session)
      .where(eq(session.id, current.session.id));

    expect(stored?.expiresAt).toEqual(refreshed?.session.expiresAt);
  });

  it("provides a single-use recovery link with a fixed short session and no password reopening", async () => {
    const auth = createAuthentication(environment.configuration, environment.database.db);

    const url = new URL(
      await createRecoveryLink(
        auth,
        environment.database.db,
        environment.configuration,
        environment.owner.email,
      ),
    );

    expect(url.search).toBe("");
    const token = new URLSearchParams(url.hash.slice(1)).get("token");

    if (!token) throw new Error("Expected recovery token");

    const [created] = await environment.database.db
      .select()
      .from(session)
      .where(eq(session.recovery, true));

    if (!created) throw new Error("Expected recovery session before verification");
    const response = await auth.api.verifyOneTimeToken({ body: { token }, asResponse: true });
    expect(response.status).toBe(200);

    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");

    const headers = new Headers({ cookie, origin: environment.configuration.PLATFORM_URL });
    const current = await auth.api.getSession({ headers });
    expect(current?.session.recovery).toBe(true);

    if (!current) throw new Error("Expected recovery session");
    expect(current.session.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(600_000);
    expect(current.session.expiresAt).toEqual(created.expiresAt);

    const revisited = await auth.api.getSession({ headers, query: { disableRefresh: false } });
    expect(revisited?.session.expiresAt).toEqual(created.expiresAt);

    const [stored] = await environment.database.db
      .select()
      .from(session)
      .where(eq(session.id, created.id));

    expect(stored?.expiresAt).toEqual(created.expiresAt);
    await expect(auth.api.verifyOneTimeToken({ body: { token } })).rejects.toBeDefined();

    const approved = await auth.handler(
      new Request(`${environment.configuration.PLATFORM_URL}/api/auth/device/approve`, {
        method: "POST",
        headers: new Headers({
          cookie,
          origin: environment.configuration.PLATFORM_URL,
          "content-type": "application/json",
        }),
        body: JSON.stringify({ userCode: "TEST-CODE" }),
      }),
    );

    expect(approved.status).toBe(403);
    await environment.database.db
      .update(session)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(session.id, current.session.id));

    const identity = createIdentityService(
      auth,
      environment.database.db,
      environment.configuration,
    );

    expect(
      (
        await identity.authenticate(
          new Request(environment.configuration.PLATFORM_URL, { headers }),
          "platform:write",
        )
      ).isErr(),
    ).toBe(true);
    await expect(
      auth.api.signInEmail({
        body: { email: environment.owner.email, password: "first-owner-password" },
      }),
    ).rejects.toMatchObject({ body: { code: "EMAIL_PASSWORD_DISABLED" } });
  });
  it("keeps startup available when sign-in publication fails and permits a settings retry", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    environment.authControl.available(false);
    const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
    const restarted = await initializeRuntime(environment.configuration, migrations);

    try {
      expect(log).toHaveBeenCalledWith(
        "App sign-in configuration could not be republished",
        expect.any(Error),
      );
      expect((await restarted.settings.inspect()).activation.state).toBe("failed");
      environment.authControl.available(true);
      expect((await restarted.settings.publish()).error).toBeNull();
    } finally {
      environment.authControl.available(true);
      log.mockRestore();
      await restarted.database.close();
      await restarted.observation.close();
    }
  });

  it("imports bootstrap settings once and preserves later API changes across startup", async () => {
    const bootstrap = join(environment.configuration.PLATFORM_STATE_DIRECTORY, "bootstrap.json");
    await environment.database.db
      .update(installation)
      .set({ ownerId: null })
      .where(eq(installation.id, installationId));
    const settings = await input();

    if (!settings.sso) throw new Error("Missing fixture provider");
    settings.sso.oidcConfig.clientSecret = "bootstrap-fixture-secret";
    await environment.database.db.delete(ssoProvider);
    await writeFile(
      bootstrap,
      JSON.stringify({
        owner: {
          name: "Automation Owner",
          email: "automation@example.test",
        },
        settings,
      }),
    );

    const configuration = {
      ...environment.configuration,
      PLATFORM_BOOTSTRAP_FILE: bootstrap,
    };

    const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
    const initialized = await initializeRuntime(configuration, migrations);

    try {
      const state = await readInstallation(initialized.database.db);
      expect(state.ownerId).not.toBeNull();
      expect(state.bootstrapPending).toBe(false);
      await initialized.settings.setExternalManagement(principal(), true);
      await initialized.database.db.update(ssoProvider).set({ domainVerified: true });
      await linkCompanyAccount(initialized.database.db, principal().id);
      await initialized.settings.activateSso(principal());
    } finally {
      await initialized.database.close();
    }

    // A stale or removed bootstrap source must not overwrite live settings or block startup.
    await writeFile(bootstrap, "not JSON anymore");
    const previous = environment.authControl.read().publications;
    environment.authControl.clearMcp();
    const restarted = await initializeRuntime(configuration, migrations);

    try {
      expect(
        (await readOrganizationSettings(restarted.database.db, "widefleet")).externallyManaged,
      ).toBe(true);
      expect(environment.authControl.read().publications).toBeGreaterThan(previous);
      expect(environment.authControl.read().mcpLogin?.platformUrl).toBe(configuration.PLATFORM_URL);
    } finally {
      await restarted.database.close();
    }
  });
});

it("resumes file initialization with the existing owner after provider discovery fails", async () => {
  const environment = await createTestEnvironment();
  const provider = await createIdentityProvider();

  try {
    const database = environment.database.db;
    await database.update(installation).set({ ownerId: null });
    await database.delete(ssoProvider);
    const bootstrap = join(environment.configuration.PLATFORM_STATE_DIRECTORY, "bootstrap.json");
    await writeFile(
      bootstrap,
      JSON.stringify({
        owner: {
          name: "File Owner",
          email: "file-owner@example.test",
        },
        settings: {
          sso: {
            providerId: "file-company",
            issuer: provider.origin,
            domain: "example.test",
            oidcConfig: {
              clientId: "app-login",
              clientSecret: "synthetic-client-secret",
              mapping: { extraFields: { groups: "roles" } },
            },
          },
        },
      }),
    );

    const configuration = {
      ...environment.configuration,
      PLATFORM_BOOTSTRAP_FILE: bootstrap,
    };

    const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
    provider.settings.available = false;

    await expect(initializeRuntime(configuration, migrations)).rejects.toThrow();
    const interrupted = await readInstallation(database);
    expect(interrupted.ownerId).not.toBeNull();
    expect(interrupted.bootstrapPending).toBe(true);
    expect(await database.select().from(ssoProvider)).toHaveLength(0);
    await expect(initializeRuntime(environment.configuration, migrations)).rejects.toThrow(
      "Restore PLATFORM_BOOTSTRAP_FILE",
    );

    provider.settings.available = true;
    const resumed = await initializeRuntime(configuration, migrations);

    try {
      const state = await readInstallation(database);
      expect(state.ownerId).toBe(interrupted.ownerId);
      expect(state.bootstrapPending).toBe(false);
      expect((await resumed.settings.inspect()).sso?.oidcConfig.mapping.extraFields.groups).toBe(
        "roles",
      );
      expect(
        await database.select().from(user).where(eq(user.email, "file-owner@example.test")),
      ).toHaveLength(1);
    } finally {
      await resumed.database.close();
    }
  } finally {
    await provider.stop();
    await environment.close();
  }
});

it("shares one credential across restarts and retires old credentials on rotation", async () => {
  const environment = await createTestEnvironment();
  const database = environment.database.db;
  const migrations = fileURLToPath(new URL("../migrations", import.meta.url));
  const path = join(environment.configuration.PLATFORM_RUNTIME_DIRECTORY, "runtime-token");

  const start = async () => {
    const prepared = await prepareInstallation(environment.configuration, migrations);
    await prepared.database.close();

    return readFile(path, "utf8");
  };

  try {
    await database.insert(agents).values({
      id: crypto.randomUUID(),
      name: "Legacy",
      organizationId: "widefleet",
      tokenHash: crypto.randomUUID(),
    });
    const key = await start();
    expect(key).toMatch(/^runtime_widefleet\.[A-Za-z0-9_-]{43}$/);
    expect(await start()).toBe(key);
    const active = () => database.select().from(agents).where(eq(agents.enabled, true));

    const hash = (value: string) => createHash("sha256").update(value).digest("hex");

    expect(await active()).toMatchObject([{ tokenHash: hash(key) }]);
    await writeFile(path, key.replace("widefleet", "other"));
    await expect(start()).rejects.toThrow("Invalid runtime credential");
    expect(await active()).toMatchObject([{ tokenHash: hash(key) }]);
    const replacement = "runtime_widefleet." + "cd".repeat(32);
    await writeFile(path, replacement);
    await start();
    expect(await active()).toMatchObject([{ tokenHash: hash(replacement) }]);
    await writeFile(path, key);
    await start();
    expect(await active()).toMatchObject([{ tokenHash: hash(replacement) }]);

    await database
      .update(agents)
      .set({ enabled: false })
      .where(eq(agents.tokenHash, hash(replacement)));
    await writeFile(path, replacement);
    await start();
    expect(await active()).toEqual([]);
    expect(await database.select().from(agents)).toHaveLength(3);
  } finally {
    await environment.close();
  }
});
