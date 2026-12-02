import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { editableSettings } from "./settings-input.ts";
import {
  googleDirectoryScopes,
  googleGroupsScope,
  googleUsersScope,
  settingsInput,
} from "@platform/contracts";
import { base64url } from "jose";
import {
  account,
  member,
  organization,
  oauthClient,
  oauthRefreshToken,
  session,
  ssoProvider,
} from "../src/lib/server/auth-schema.ts";
import { organizationRuntimes, organizationSettings } from "../src/lib/server/schema.ts";
import { parseKeyring } from "@platform/contracts/keyring";
import { createSecretEncryption, generateKeyring } from "../src/lib/server/secret-encryption.ts";
import { createSettingsService } from "../src/lib/server/settings.ts";
import { createDirectoryConnection } from "../src/lib/server/directory-connection.ts";
import { cliClientId } from "../src/lib/server/auth-options.ts";
import { readAppLogin, appLoginClientId } from "../src/lib/server/app-login-client.ts";
import {
  createTestEnvironment,
  organizationCredential,
  linkCompanyAccount,
} from "./environment.ts";

describe("Organization login settings", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  let settings: ReturnType<typeof createSettingsService>;

  beforeAll(async () => {
    environment = await createTestEnvironment();
    settings = createSettingsService(
      environment.configuration,
      environment.database.db,
      environment.encryption,
      () => null,
      true,
    );
  });
  afterAll(async () => environment?.close());

  const company = async (slug: string) => {
    const organizationId = crypto.randomUUID();
    await environment.database.db
      .insert(organization)
      .values({ id: organizationId, name: slug, slug, createdAt: new Date() });
    await environment.database.db.insert(organizationRuntimes).values({ organizationId });
    await environment.database.db.insert(member).values({
      id: crypto.randomUUID(),
      userId: environment.owner.id,
      organizationId,
      role: "owner",
      createdAt: new Date(),
    });

    const input = settingsInput.parse({
      directory: {
        clientId: `${slug}-directory`,
        clientSecret: `${slug}-directory-secret`,
      },
      sso: {
        appIdentityType: "entra",
        providerId: slug,
        domain: "example.test",
        issuer: `${environment.environment.ENTRA_AUTHORITY}/${environment.environment.ENTRA_TENANT_ID}/v2.0`,
        oidcConfig: { clientId: `${slug}-management`, clientSecret: `${slug}-management-secret` },
      },
      externallyManaged: false,
    });

    const principal = {
      ...environment.owner,
      role: "owner" as const,
      admin: false,
      creator: true,
      application: { organizationId, admin: true },
    };

    await settings.initialize(
      input,
      organizationId,
      await organizationCredential(environment, principal),
    );
    await environment.database.db
      .update(ssoProvider)
      .set({ domainVerified: true })
      .where(eq(ssoProvider.organizationId, organizationId));

    await linkCompanyAccount(environment.database.db, principal.id, organizationId);
    await settings.activateSso(principal);
    // The fixture link only satisfies activation; these tests manage the provider itself.
    await environment.database.db.delete(account).where(eq(account.userId, principal.id));

    return { organizationId, principal, input };
  };

  it("preserves organization credentials when importing public settings", async () => {
    const first = await company("settings-first");
    const second = await company("settings-second");
    const saved = await settings.read(first.principal);

    const foreign = settingsInput.parse({
      ...second.input,
      directory: saved.settings.directory,
    });

    await expect(
      settings.update(
        second.principal,
        { ...foreign, acknowledgeRestart: false },
        false,
        await organizationCredential(environment, second.principal),
      ),
    ).resolves.toMatchObject({ settings: { directory: { clientId: "settings-first-directory" } } });
    expect((await settings.resolve(second.organizationId)).identity?.directory?.clientSecret).toBe(
      "settings-second-directory-secret",
    );
    expect((await settings.resolve(second.organizationId)).identity?.management.clientSecret).toBe(
      "settings-second-management-secret",
    );
    // Entra sign-in copies each person's photo from Microsoft Graph.
    expect((await settings.resolve(second.organizationId)).identity?.scopes).toEqual([
      "openid",
      "profile",
      "email",
      "User.Read",
    ]);
    await settings.update(
      second.principal,
      { ...settingsInput.parse({ sso: null }), acknowledgeRestart: false },
      false,
      await organizationCredential(environment, second.principal),
    );
    expect((await settings.resolve(first.organizationId)).identity?.management.clientSecret).toBe(
      "settings-first-management-secret",
    );
    expect((await settings.resolve(second.organizationId)).identity).toBeNull();
  });

  it("keeps the Google Workspace access an administrator grants the directory client", async () => {
    const target = await company("settings-google-directory");

    const google = (clientId: string) =>
      settingsInput.parse({
        ...target.input,
        sso: {
          ...target.input.sso,
          appIdentityType: "google",
          issuer: "https://accounts.google.com",
        },
        directory: { clientId, clientSecret: "google-directory-secret" },
      });

    const save = async (input: z.infer<typeof settingsInput>) =>
      settings.update(
        target.principal,
        { ...input, acknowledgeRestart: false },
        false,
        await organizationCredential(environment, target.principal),
      );

    await save(google("google-directory"));

    const idToken = (claims: { sub: string; email: string; hd: string }) =>
      `${base64url.encode(JSON.stringify({ alg: "RS256" }))}.${base64url.encode(JSON.stringify(claims))}.signature`;

    const granted = {
      access_token: "admin-access",
      refresh_token: "admin-refresh",
      scope: googleDirectoryScopes.join(" "),
      id_token: idToken({ sub: "1001", email: "admin@example.test", hd: "example.test" }),
    };

    let tokens = granted;
    const exchanges: URLSearchParams[] = [];
    const published: string[] = [];
    let duringCompletion: (() => Promise<void>) | undefined;

    const connection = createDirectoryConnection(
      environment.configuration,
      environment.database.db,
      environment.encryption,
      async (organizationId) => {
        published.push(organizationId);
      },
      async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);

        if (url.href === "https://oauth2.googleapis.com/token") {
          exchanges.push(new URLSearchParams(await request.text()));

          return Response.json(tokens);
        }

        expect(request.headers.get("authorization")).toBe("Bearer admin-access");

        if (url.pathname === "/admin/directory/v1/users/1001") {
          await duringCompletion?.();

          return Response.json({ customerId: "C0123" });
        }

        if (url.pathname === "/v1/groups:search") {
          expect(url.searchParams.get("query")).toContain("parent == 'customers/C0123'");

          return Response.json({ groups: [] });
        }

        throw new Error(`Unexpected request ${request.url}`);
      },
    );

    const start = async () => {
      const url = new URL((await connection.start(target.principal)).url);

      return { url, state: url.searchParams.get("state") ?? "" };
    };

    const { url, state } = await start();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "google-directory",
      redirect_uri: `${environment.configuration.PLATFORM_URL}/directory/google`,
      access_type: "offline",
      prompt: "consent",
      hd: "example.test",
      code_challenge_method: "S256",
    });
    expect(url.searchParams.get("scope")?.split(" ")).toEqual(
      expect.arrayContaining([googleUsersScope, googleGroupsScope]),
    );
    expect(connection.organizationOf(state)).toBe(target.organizationId);

    // Only the administrator who started the connection completes it, with its own state.
    await expect(
      connection.complete(
        { ...target.principal, id: "another-administrator" },
        { state, code: "code" },
      ),
    ).rejects.toMatchObject({
      message: "The connection request expired. Connect the directory again.",
    });
    await expect(
      connection.complete(target.principal, { state: `${state}x`, code: "code" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(exchanges).toEqual([]);

    // Google lets people allow only some of the requested permissions.
    tokens = { ...granted, scope: `openid email ${googleUsersScope}` };
    await expect(
      connection.complete(target.principal, { state, code: "code" }),
    ).rejects.toMatchObject({
      message:
        "Allow Widefleet to see users and groups on your domain when Google asks, then connect again.",
    });

    tokens = {
      ...granted,
      id_token: idToken({ sub: "2002", email: "admin@other.test", hd: "other.test" }),
    };
    await expect(
      connection.complete(target.principal, { state, code: "code" }),
    ).rejects.toMatchObject({
      message: "Connect with an administrator account of example.test.",
    });

    tokens = granted;
    await expect(connection.complete(target.principal, { state, code: "code" })).resolves.toEqual({
      account: "admin@example.test",
    });
    // Apps receive the directory with the next publication.
    expect(published).toEqual([target.organizationId]);

    const exchange = Object.fromEntries(exchanges.at(-1) ?? []);
    expect(exchange).toMatchObject({
      grant_type: "authorization_code",
      code: "code",
      client_id: "google-directory",
      client_secret: "google-directory-secret",
      redirect_uri: `${environment.configuration.PLATFORM_URL}/directory/google`,
    });
    expect(
      base64url.encode(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(exchange["code_verifier"]),
          ),
        ),
      ),
    ).toBe(url.searchParams.get("code_challenge"));

    expect((await settings.resolve(target.organizationId)).identity?.directory?.grant).toEqual({
      refreshToken: "admin-refresh",
      account: "admin@example.test",
      customerId: "C0123",
      domain: "example.test",
    });
    await expect(settings.overview(target.principal)).resolves.toMatchObject({
      directoryAccount: "admin@example.test",
      directoryCallbackUrl: `${environment.configuration.PLATFORM_URL}/directory/google`,
    });

    // Saving the same client keeps the access; another client needs its own.
    await save(google("google-directory"));
    expect(
      (await settings.resolve(target.organizationId)).identity?.directory?.grant?.account,
    ).toBe("admin@example.test");

    // Access granted in another Workspace domain never serves this one.
    const domain = (value: string) =>
      environment.database.db
        .update(ssoProvider)
        .set({ domain: value })
        .where(eq(ssoProvider.organizationId, target.organizationId));

    await domain("other.test");
    expect((await settings.resolve(target.organizationId)).identity?.directory?.grant).toBeNull();
    await domain("example.test");

    // The sign-in client asks Google for offline access at every sign-in, so it cannot be shared.
    await expect(
      settings.plan(target.principal, google(target.input.sso?.oidcConfig.clientId ?? "")),
    ).rejects.toMatchObject({
      message: "Use a separate OAuth client for the Google Workspace directory",
    });

    // A save while the administrator is at Google keeps the replaced client's access out.
    const pending = await start();
    duringCompletion = async () => {
      duringCompletion = undefined;
      await save(google("replaced-directory"));
    };

    await expect(
      connection.complete(target.principal, { state: pending.state, code: "code" }),
    ).rejects.toMatchObject({
      message: "The directory client changed. Connect the directory again.",
    });
    expect((await settings.resolve(target.organizationId)).identity?.directory?.grant).toBeNull();
    await save(google("another-directory"));
    expect((await settings.resolve(target.organizationId)).identity?.directory?.grant).toBeNull();
    await expect(settings.overview(target.principal)).resolves.toMatchObject({
      directoryAccount: null,
    });

    // A connection started for the earlier client cannot finish for the new one.
    await expect(
      connection.complete(target.principal, { state, code: "code" }),
    ).rejects.toMatchObject({
      message: "The directory client changed. Connect the directory again.",
    });
  });

  it("switches from Entra to Google with optional group scope and no directory credentials", async () => {
    const target = await company("settings-google-switch");

    const input = settingsInput.parse({
      ...target.input,
      sso: {
        ...target.input.sso,
        appIdentityType: "google",
        issuer: "https://accounts.google.com",
        oidcConfig: {
          ...target.input.sso?.oidcConfig,
          scopes: ["openid", "profile", "email", googleGroupsScope],
        },
      },
      directory: null,
    });

    await settings.plan(target.principal, input);
    await settings.update(
      target.principal,
      { ...input, acknowledgeRestart: false },
      false,
      await organizationCredential(environment, target.principal),
    );
    const identity = (await settings.resolve(target.organizationId)).identity;
    expect(identity?.provider.type).toBe("google");
    expect(identity?.scopes).toContain(googleGroupsScope);
    expect(identity?.directory).toBeNull();

    const multiDomain = settingsInput.parse({
      ...input,
      sso: { ...input.sso, domain: `${input.sso?.domain},alias.example.test` },
    });

    await expect(settings.plan(target.principal, multiDomain)).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "Google Workspace app identity supports one company email domain",
    });
    await expect(
      settings.plan(
        target.principal,
        settingsInput.parse({
          ...multiDomain,
          sso: { ...multiDomain.sso, appIdentityType: "oidc" },
        }),
      ),
    ).resolves.toBeDefined();
  });

  it("requires company SSO for company addresses once SSO is active until administrators allow others", async () => {
    const target = await company("domain-sso");

    const stored = async () =>
      (
        await environment.database.db
          .select({
            ssoRequired: organizationSettings.ssoRequired,
            domainSsoRequired: organizationSettings.domainSsoRequired,
          })
          .from(organizationSettings)
          .where(eq(organizationSettings.organizationId, target.organizationId))
      )[0];

    expect((await settings.read(target.principal)).domainSsoRequired).toBe(true);
    expect((await settings.setDomainSso(target.principal, false, true)).domainSsoRequired).toBe(
      false,
    );
    // External management keeps browser pages read-only; API and CLI writes stay available.
    await settings.setExternalManagement(target.principal, true);
    await expect(settings.setDomainSso(target.principal, true, true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect((await settings.setDomainSso(target.principal, true, false)).domainSsoRequired).toBe(
      true,
    );
    await settings.setExternalManagement(target.principal, false);
    await settings.update(
      target.principal,
      { ...settingsInput.parse({ sso: null }), acknowledgeRestart: false },
      false,
      await organizationCredential(environment, target.principal),
    );
    expect(await stored()).toEqual({ ssoRequired: false, domainSsoRequired: false });
    await expect(settings.setDomainSso(target.principal, true, false)).rejects.toMatchObject({
      code: "CONFLICT",
      message: "Activate company SSO with a verified domain first",
    });
  });

  it("disables the built-in app client for company SSO and restores the encrypted secret on return", async () => {
    const target = await company("settings-toggle");
    const fallback = { ...settingsInput.parse({ sso: null }), acknowledgeRestart: false };
    await settings.update(
      target.principal,
      fallback,
      false,
      await organizationCredential(environment, target.principal),
    );

    const readClient = () =>
      readAppLogin(
        environment.database.db,
        environment.configuration,
        environment.encryption,
        target.organizationId,
      );

    const original = await readClient();
    expect(original?.management.clientSecret).toBeTruthy();

    const [stored] = await environment.database.db
      .select()
      .from(organizationSettings)
      .where(eq(organizationSettings.organizationId, target.organizationId));

    if (!original?.management.clientSecret) throw new Error("Expected generated credentials");
    expect(stored?.appClientSecret).not.toContain(original.management.clientSecret);

    const disabled = async () => {
      const [client] = await environment.database.db
        .select()
        .from(oauthClient)
        .where(eq(oauthClient.clientId, appLoginClientId(target.organizationId)));

      return client?.disabled;
    };

    expect(await disabled()).toBe(false);
    await settings.update(
      target.principal,
      { ...target.input, acknowledgeRestart: false },
      false,
      await organizationCredential(environment, target.principal),
    );
    await environment.database.db
      .update(ssoProvider)
      .set({ domainVerified: true })
      .where(eq(ssoProvider.organizationId, target.organizationId));
    await linkCompanyAccount(environment.database.db, target.principal.id, target.organizationId);
    await settings.activateSso(target.principal);
    expect(await disabled()).toBe(true);
    await settings.update(
      target.principal,
      fallback,
      false,
      await organizationCredential(environment, target.principal),
    );
    expect(await disabled()).toBe(false);
    expect(await readClient()).toEqual(original);
  });

  it("preserves sessions and refresh grants when a provider update is rejected or the provider is removed", async () => {
    const target = await company("settings-replacement");
    const other = await company("settings-unrelated");
    const credential = await organizationCredential(environment, target.principal);
    const unrelated = await organizationCredential(environment, other.principal);
    const current = await credential.auth.api.getSession({ headers: credential.headers });
    const otherSession = await unrelated.auth.api.getSession({ headers: unrelated.headers });

    if (!current || !otherSession) throw new Error("Missing fixture sessions");
    const original = await settings.read(target.principal);

    if (!original.sso) throw new Error("Missing SSO fixture");
    await environment.database.db.insert(account).values({
      id: crypto.randomUUID(),
      userId: target.principal.id,
      accountId: "same-subject-can-exist-at-a-different-provider",
      providerId: original.sso.providerId,
    });
    const tokenId = crypto.randomUUID();
    await environment.database.db.insert(oauthRefreshToken).values({
      id: tokenId,
      token: crypto.randomUUID(),
      clientId: cliClientId,
      userId: target.principal.id,
      sessionId: current.session.id,
      referenceId: `organization:${target.organizationId}`,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      scopes: ["platform:read"],
    });
    const changed = editableSettings(original);

    if (!changed.sso) throw new Error("Missing identity");
    changed.sso.oidcConfig.clientId = "replacement-management-client";

    await expect(
      settings.update(
        target.principal,
        { ...changed, acknowledgeRestart: false },
        false,
        credential,
      ),
    ).rejects.toThrow();
    expect((await settings.read(target.principal)).sso).toEqual(original.sso);
    expect(
      await environment.database.db
        .select()
        .from(account)
        .where(eq(account.providerId, original.sso.providerId)),
    ).toHaveLength(1);
    expect(
      await environment.database.db
        .select()
        .from(session)
        .where(eq(session.id, current.session.id)),
    ).toHaveLength(1);
    await settings.update(
      target.principal,
      { ...settingsInput.parse({ sso: null }), acknowledgeRestart: false },
      false,
      credential,
    );
    expect(
      await environment.database.db
        .select()
        .from(account)
        .where(eq(account.providerId, original.sso.providerId)),
    ).toEqual([]);
    expect(
      await environment.database.db
        .select()
        .from(oauthRefreshToken)
        .where(eq(oauthRefreshToken.id, tokenId)),
    ).toHaveLength(1);
    expect(
      await environment.database.db
        .select()
        .from(session)
        .where(eq(session.id, current.session.id)),
    ).toHaveLength(1);
    expect(
      await environment.database.db
        .select()
        .from(session)
        .where(eq(session.id, otherSession.session.id)),
    ).toHaveLength(1);
  });

  it("reads the selected provider and observes rotation, deletion and wrong encryption keys", async () => {
    const first = await company("settings-rotation");
    const context = { kind: "sso-provider-config", field: "oidcConfig" } as const;

    const [provider] = await environment.database.db
      .select()
      .from(ssoProvider)
      .where(eq(ssoProvider.organizationId, first.organizationId));

    if (!provider?.oidcConfig) throw new Error("Missing provider");

    const config = z
      .record(z.string(), z.json())
      .parse(JSON.parse(await environment.encryption.decrypt(context, provider.oidcConfig)));

    await environment.database.db
      .update(ssoProvider)
      .set({
        oidcConfig: await environment.encryption.encrypt(
          context,
          JSON.stringify({ ...config, clientSecret: "rotated-login-secret" }),
        ),
      })
      .where(eq(ssoProvider.id, provider.id));
    expect((await settings.resolve(first.organizationId)).identity?.management.clientSecret).toBe(
      "rotated-login-secret",
    );

    const wrongKey = createSettingsService(
      environment.configuration,
      environment.database.db,
      createSecretEncryption({ keyring: parseKeyring(generateKeyring(), "test") }),
      () => null,
    );

    await expect(wrongKey.resolve(first.organizationId)).rejects.toThrow();
    await environment.database.db.delete(ssoProvider).where(eq(ssoProvider.id, provider.id));
    expect((await settings.resolve(first.organizationId)).identity).toBeNull();
  });

  it("publishes initial email sign-in without replacing organization settings or rotating its credentials", async () => {
    const organizationId = crypto.randomUUID();
    await environment.database.db.insert(organization).values({
      id: organizationId,
      name: "Email sign-in",
      slug: "settings-email-publication",
      createdAt: new Date(),
    });

    const readClient = () =>
      readAppLogin(
        environment.database.db,
        environment.configuration,
        environment.encryption,
        organizationId,
      );

    expect(await readClient()).toBeNull();
    const first = await settings.publish(organizationId);
    const credentials = await readClient();
    expect(credentials?.management.clientSecret).toBeTruthy();
    expect(first.settings).toEqual({
      directory: null,
      directoryFields: [],
      externallyManaged: false,
      embeddingOrigins: [],
    });
    expect(first.error).toBeNull();
    await settings.publish(organizationId);
    expect(await readClient()).toEqual(credentials);
    expect((await settings.resolve(organizationId)).state.settings).toEqual(first.settings);
    expect(
      await environment.database.db
        .select({ disabled: oauthClient.disabled })
        .from(oauthClient)
        .where(eq(oauthClient.clientId, appLoginClientId(organizationId))),
    ).toEqual([{ disabled: false }]);
  });
});
