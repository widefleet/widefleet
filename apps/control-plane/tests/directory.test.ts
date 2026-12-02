import { describe, expect, it } from "vitest";
import { configurationSchema } from "../src/lib/server/config.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { installationSettings } from "./installation/settings.ts";
import { companyAccountProvider } from "../src/lib/server/company-identity.ts";
import { companyIdentity } from "../src/lib/server/company-identity.ts";

// Apps of these organizations sign in through their company directory, not Widefleet.
const noMembers = {
  search: async () => [],
  teams: async () => [],
  teamsById: async () => [],
  lookup: async () => [],
};

const creator = {
  id: "fixture-user",
  name: "Creator",
  email: "creator@example.test",
  role: "member" as const,
  admin: false,
  creator: true,
  application: {
    organizationId: "widefleet",
    admin: false,
  },
};

const configuration = {
  ...configurationSchema.parse({
    ...installationSettings,
    S3_ENDPOINT: "http://127.0.0.1:25400",
    S3_BUCKET: "artifacts",
  }),
  IDENTITY: companyIdentity.parse({
    provider: { type: "entra", tenantId: installationSettings.ENTRA_TENANT_ID, label: "Microsoft" },
    management: {
      clientId: installationSettings.ENTRA_CLIENT_ID,
      clientSecret: installationSettings.ENTRA_CLIENT_SECRET,
    },
    directory: { clientId: "directory", clientSecret: "directory-secret" },
  }),
};

describe("company directory", () => {
  it("tells Google Workspace organizations to name groups by their email address", async () => {
    const directory = createDirectory(
      async () =>
        companyIdentity.parse({
          provider: { type: "google", domain: "example.test" },
          management: { clientId: "login", clientSecret: "synthetic-secret" },
        }),
      noMembers,
      async () => {
        throw new Error("Unexpected directory request");
      },
    );

    const result = await directory.groups.search(creator.application.organizationId, {
      query: "Accounting",
      limit: 10,
    });

    expect(result.isErr()).toBe(true);

    if (result.isErr())
      expect(result.error.message).toContain("use that address as the group's ID");
  });
  it("separates organization tokens and refreshes credentials after a configuration change", async () => {
    const identities = new Map([
      [
        "first",
        {
          ...configuration.IDENTITY,
          directory: { clientId: "first", clientSecret: "first-secret", fields: [] },
        },
      ],
      [
        "second",
        {
          ...configuration.IDENTITY,
          directory: { clientId: "second", clientSecret: "second-secret", fields: [] },
        },
      ],
    ]);

    const tokenRequests: string[] = [];
    const graphRequests: (string | null)[] = [];

    const directory = createDirectory(
      async (id) => identities.get(id) ?? null,
      noMembers,
      async (input, init) => {
        const request = new Request(input, init);

        if (request.url.endsWith("/token")) {
          const secret = new URLSearchParams(await request.text()).get("client_secret") ?? "";
          tokenRequests.push(secret);

          return Response.json({ access_token: secret, expires_in: 3600 });
        }

        graphRequests.push(request.headers.get("authorization"));

        return Response.json({ value: [] });
      },
    );

    const search = async (id: string) => {
      const result = await directory.groups.search(id, { query: "Team", limit: 10 });

      expect(result.isOk()).toBe(true);
    };

    await search("first");
    await search("second");
    await search("first");
    identities.set("first", {
      ...configuration.IDENTITY,
      directory: { clientId: "first", clientSecret: "rotated-first-secret", fields: [] },
    });
    await search("first");
    await search("second");
    expect(tokenRequests).toEqual(["first-secret", "second-secret", "rotated-first-secret"]);
    expect(graphRequests).toEqual([
      "Bearer first-secret",
      "Bearer second-secret",
      "Bearer first-secret",
      "Bearer rotated-first-secret",
      "Bearer second-secret",
    ]);
  });

  it("answers another organization from its own teams, never with the installation's directory", async () => {
    let calls = 0;

    const directory = createDirectory(
      async (id) => (id === "widefleet" ? configuration.IDENTITY : null),
      noMembers,
      async () => {
        calls++;

        return Response.json({ value: [] });
      },
    );

    const result = await directory.groups.search("another-organization", {
      query: "Engineering",
      limit: 10,
    });

    expect(result.unwrap()).toEqual({ groups: [], cursor: null });
    expect(calls).toBe(0);
  });

  it("lists every group a page at a time and reads only Graph's group list with a cursor", async () => {
    const requests: URL[] = [];

    const directory = createDirectory(
      async () => configuration.IDENTITY,
      noMembers,
      async (input, init) => {
        const request = new Request(input, init);

        if (request.url.endsWith("/token"))
          return Response.json({ access_token: "fixture-token", expires_in: 3600 });
        requests.push(new URL(request.url));

        const page = {
          value: [{ id: "00000000-0000-4000-8000-000000000011", displayName: "Einkauf" }],
        };

        // The first page links the next one.
        return Response.json(
          new URL(request.url).searchParams.has("$skiptoken")
            ? page
            : {
                ...page,
                "@odata.nextLink": "https://graph.microsoft.com/v1.0/groups?$skiptoken=next",
              },
        );
      },
    );

    const first = (
      await directory.groups.search(creator.application.organizationId, { limit: 1 })
    ).unwrap();

    expect(requests[0]?.searchParams.has("$search")).toBe(false);
    expect(requests[0]?.searchParams.get("$orderby")).toBe("displayName");

    const cursor = first.cursor ?? "";
    expect(
      (
        await directory.groups.search(creator.application.organizationId, { limit: 1, cursor })
      ).unwrap().cursor,
    ).toBeNull();
    expect(requests[1]?.href).toBe("https://graph.microsoft.com/v1.0/groups?$skiptoken=next");

    const users = Buffer.from(
      JSON.stringify({
        list: "groups",
        query: null,
        next: "https://graph.microsoft.com/v1.0/users",
      }),
    ).toString("base64url");

    const rejected = await directory.groups.search(creator.application.organizationId, {
      limit: 1,
      cursor: users,
    });

    expect(rejected.isErr() && rejected.error.message).toBe(
      "The cursor is not valid for this search; search again.",
    );
    expect(requests).toHaveLength(2);
  });

  it("returns native group IDs and names through one search contract and reuses the application token", async () => {
    const requests: Request[] = [];

    const directory = createDirectory(
      async (id) => (id === "widefleet" ? configuration.IDENTITY : null),
      noMembers,
      async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);

        if (request.url.endsWith("/token")) {
          const fields = new URLSearchParams(await request.text());
          expect(fields.get("grant_type")).toBe("client_credentials");
          expect(fields.get("client_secret")).toBe("directory-secret");

          return Response.json({ access_token: "fixture-token", expires_in: 3600 });
        }

        expect(request.headers.get("authorization")).toBe("Bearer fixture-token");
        expect(new URL(request.url).searchParams.get("$search")).toBe('"displayName:Einkauf"');
        // Graph v1.0 finds names with "&" only with the current search behavior.
        expect(request.headers.get("prefer")).toBe("legacySearch=false");

        expect(new URL(request.url).searchParams.get("$top")).toBe("1");

        return Response.json({
          value: [
            {
              id: "00000000-0000-4000-8000-000000000011",
              displayName: "Einkauf",
              description: "Procurement",
            },
          ],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/groups?$top=1&$skiptoken=next",
        });
      },
    );

    const results = await Promise.all([
      directory.groups.search(creator.application.organizationId, { query: "Einkauf", limit: 1 }),
      directory.groups.search(creator.application.organizationId, { query: "Einkauf", limit: 1 }),
    ]);

    for (const result of results) {
      expect(result.isOk()).toBe(true);

      if (result.isOk())
        expect(result.value).toEqual({
          groups: [
            {
              id: "00000000-0000-4000-8000-000000000011",
              name: "Einkauf",
              description: "Procurement",
              source: "Microsoft",
            },
          ],
          cursor: Buffer.from(
            JSON.stringify({
              list: "groups",
              query: "Einkauf",
              next: "https://graph.microsoft.com/v1.0/groups?$top=1&$skiptoken=next",
            }),
          ).toString("base64url"),
        });
    }

    // Concurrent calls never wait on another request's token request; later ones reuse a token.
    const tokens = () => requests.filter((request) => request.url.endsWith("/token")).length;
    const concurrent = tokens();
    expect(concurrent).toBeGreaterThanOrEqual(1);
    await directory.groups.search(creator.application.organizationId, {
      query: "Einkauf",
      limit: 1,
    });
    expect(tokens()).toBe(concurrent);
  });

  it("distinguishes unavailable, unconfigured and forbidden searches from an empty directory", async () => {
    let calls = 0;

    const transport: typeof fetch = async () => {
      calls++;

      return new Response("permission denied with sensitive upstream details", { status: 403 });
    };

    const directory = createDirectory(
      async (id) => (id === "widefleet" ? configuration.IDENTITY : null),
      noMembers,
      transport,
    );

    // Only people who may create apps read the directory as agents do.
    const denied = directory.organizationFor({ ...creator, creator: false });

    expect(denied.isErr()).toBe(true);
    expect(calls).toBe(0);

    const disabled = createDirectory(
      async () => ({ ...configuration.IDENTITY, directory: null }),
      noMembers,
      transport,
    );

    expect(
      (
        await disabled.groups.search(creator.application.organizationId, {
          query: "Einkauf",
          limit: 10,
        })
      ).isErr(),
    ).toBe(true);
    expect(calls).toBe(0);

    const failure = await directory.groups.search(creator.application.organizationId, {
      query: "Einkauf",
      limit: 10,
    });

    expect(failure.isErr()).toBe(true);

    if (failure.isErr()) expect(failure.error.message).not.toContain("sensitive upstream");
  });

  it("reports a failed request and drops a rejected token however its body cleanup ends", async () => {
    // A body whose cancellation rejects, or never settles.
    const body = (cancel: () => Promise<void>) => new ReadableStream({ cancel });
    let tokenCleanup: () => Promise<void> = () => Promise.reject(new Error("cancel failed"));
    let tokens = 0;
    let searches = 0;

    const directory = createDirectory(
      async () => configuration.IDENTITY,
      noMembers,
      async (input, init) => {
        const request = new Request(input, init);

        if (request.url.endsWith("/token")) {
          tokens++;

          return tokens === 1
            ? new Response(body(tokenCleanup), { status: 400 })
            : Response.json({ access_token: `token-${tokens}`, expires_in: 3600 });
        }

        searches++;

        return searches === 1
          ? new Response(
              body(() => new Promise(() => {})),
              { status: 401 },
            )
          : Response.json({ value: [] });
      },
    );

    const search = () =>
      directory.groups.search(creator.application.organizationId, { query: "Einkauf", limit: 10 });

    // The authentication error stays, even when cleanup fails.
    const unauthenticated = await search();
    expect(unauthenticated.isErr() && unauthenticated.error.message).toContain(
      "could not authenticate",
    );

    // Graph rejects the token; cleanup never ends, and the next search gets a new token.
    tokenCleanup = () => Promise.resolve();
    expect((await search()).isErr()).toBe(true);
    expect((await search()).isOk()).toBe(true);
    expect(tokens).toBe(3);
  });

  it("preserves existing Entra account keys while isolating generic OIDC issuers", () => {
    expect(companyAccountProvider(configuration.IDENTITY)).toBe("microsoft");

    const identity = (issuer: string) =>
      companyIdentity.parse({
        provider: { type: "oidc", issuer, label: "Company" },
        management: { clientId: "client", clientSecret: "secret" },
      });

    expect(companyAccountProvider(identity("https://login.example.test"))).toBe(
      companyAccountProvider(identity("https://login.example.test/")),
    );
    expect(companyAccountProvider(identity("https://login.example.test"))).not.toBe(
      companyAccountProvider(identity("https://another.example.test")),
    );
  });
});
