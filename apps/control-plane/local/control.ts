import * as contract from "@platform/contracts";
import { eq } from "drizzle-orm";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { z } from "zod";
import { account, user, member, ssoProvider } from "../src/lib/server/auth-schema.ts";
import { apiResource } from "../src/lib/server/auth-options.ts";
import { createAuthentication } from "../src/lib/server/auth.ts";
import { enrollCompanyUser } from "../src/lib/server/organization.ts";
import { readConfiguration } from "../src/lib/server/config.ts";
import { createDatabase } from "../src/lib/server/database.ts";
import { installationKeys } from "../src/lib/server/installation-files.ts";
import { installation } from "../src/lib/server/schema.ts";
import { installationId } from "../src/lib/server/installation-store.ts";
import { requireLocal, tenant, authority, clientId, clientSecret } from "./settings.ts";

requireLocal();

const configuration = readConfiguration();

if (
  configuration.DATABASE_URL !==
  "postgres://widefleet:local-demo-only@postgres:5432/widefleet_local"
)
  throw new Error("Local fixtures require the local Compose database");

const command = process.argv[2];

const stateSchema = z.object({ appId: z.uuid() });

const stateFile = "/data/demo.json";

const readState = async () => stateSchema.parse(JSON.parse(await readFile(stateFile, "utf8")));

const run = async (executable: string, args: string[], token?: string) => {
  const environment = { ...process.env };

  if (token) environment["PLATFORM_ACCESS_TOKEN"] = token;

  const child = spawn(executable, args, {
    cwd: "/workspace/starters/sveltekit",
    stdio: "inherit",
    env: environment,
  });

  const stop = () => {
    child.kill("SIGTERM");
  };

  process.on("SIGTERM", stop);

  try {
    const [code] = z
      .tuple([z.number().nullable(), z.string().nullable()])
      .parse(await once(child, "exit"));

    if (code !== 0) throw new Error(`${executable} exited unsuccessfully`);
  } finally {
    process.off("SIGTERM", stop);
  }
};

{
  const database = createDatabase(configuration);

  try {
    if (command === "seed") {
      const identities = z
        .array(
          z.object({ userId: z.string(), email: z.email(), name: z.string(), objectId: z.uuid() }),
        )
        .parse(JSON.parse(await readFile("/data/identities.json", "utf8")));

      await database.db.transaction(async (transaction) => {
        for (const identity of identities) {
          await transaction
            .insert(user)
            .values({
              id: identity.userId,
              name: identity.name,
              email: identity.email.toLowerCase(),
              emailVerified: true,
            })
            .onConflictDoUpdate({
              target: user.id,
              set: { email: identity.email.toLowerCase() },
            });
          await transaction
            .insert(account)
            .values({
              id: `${identity.userId}-microsoft`,
              userId: identity.userId,
              providerId: "microsoft",
              accountId: identity.objectId,
            })
            .onConflictDoUpdate({ target: account.id, set: { accountId: identity.objectId } });
        }
      });
    }

    const keys = await installationKeys(configuration);
    const auth = createAuthentication(configuration, database.db, { encryption: keys.encryption });

    const identities = await database.db
      .select()
      .from(account)
      .where(eq(account.providerId, "microsoft"));

    for (const identity of identities) await enrollCompanyUser(database.db, identity.userId);

    const now = Math.floor(Date.now() / 1000);

    const { token } = await auth.api.signJWT({
      body: {
        payload: {
          sub: "local-admin",
          reference_id: "organization:widefleet",
          aud: apiResource(configuration),
          iss: `${configuration.PLATFORM_URL}/api/auth`,
          iat: now,
          exp: now + 300,
          scope: "platform:read platform:write network:manage",
        },
      },
    });

    const api = async (
      path: string,
      body?: z.input<typeof contract.settingsUpdate> | z.input<typeof contract.createAppInput>,
      method = body ? "POST" : "GET",
    ) => {
      const options: RequestInit = {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          origin: configuration.PLATFORM_URL,
          "content-type": "application/json",
        },
      };

      if (body) options.body = JSON.stringify(body);

      const response = await fetch(`${configuration.PLATFORM_URL}/api/v1${path}`, options);

      if (!response.ok)
        throw new Error(`Local API ${path}: ${response.status} ${await response.text()}`);

      return z.json().parse(await response.json());
    };

    if (command === "seed") {
      await database.db
        .update(member)
        .set({ role: "owner" })
        .where(eq(member.userId, "local-admin"));

      await api(
        "/settings",
        {
          acknowledgeRestart: true,
          externallyManaged: false,
          directory: null,
          sso: {
            // Use the emulator's OIDC claims. Its tokens cannot query Microsoft Graph for groups.
            appIdentityType: "oidc",
            providerId: "microsoft",
            domain: "example.test",
            issuer: `${authority}/${tenant}/v2.0`,
            oidcConfig: {
              clientId,
              clientSecret,
              pkce: true,
              scopes: ["openid", "profile", "email"],
              mapping: { name: "name", email: "email", extraFields: { groups: "groups" } },
            },
          },
        },
        "PUT",
      );

      // The guarded local demo uses its own synthetic DNS/IdP identities.
      await database.db
        .update(ssoProvider)
        .set({ domainVerified: true })
        .where(eq(ssoProvider.organizationId, installationId));

      const applied = contract.settingsView.parse(
        await api("/settings/activate-sso", undefined, "POST"),
      );

      if (applied.activation.state !== "active") throw new Error(applied.activation.message);
      await database.db
        .update(installation)
        .set({ ownerId: "local-admin" })
        .where(eq(installation.id, installationId));
    }

    if (command === "seed") {
      const knownApps = z.array(contract.appListEntry).parse(await api("/apps"));

      const demo =
        knownApps.find((app) => app.slug === "team-notes") ??
        contract.app.parse(
          await api("/apps", {
            slug: "team-notes",
            displayName: "Team Notes",
            parentId: null,
          }),
        );

      await writeFile(stateFile, JSON.stringify({ appId: demo.id }), {
        mode: 0o600,
      });
      console.info("Local administrator and example app are ready");
    } else if (command === "deploy") {
      const state = await readState();
      await run("widefleet", ["deploy", state.appId], token);
    } else if (command === "cli") {
      await run("widefleet", process.argv.slice(3), token);
    } else if (command === "app-id") {
      console.info((await readState()).appId);
    } else throw new Error("Unknown local command");
  } finally {
    await database.close();
  }
}
