import { googleGroupsScope } from "@platform/contracts";
import { describe, expect, it } from "vitest";
import { companyIdentity } from "../src/lib/server/company-identity.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { googleField } from "@platform/directory";

const noMembers = {
  search: async () => [],
  teams: async () => [],
  memberships: async () => [],
  teamsById: async () => [],
  teamMembers: async () => [],
  lookup: async () => [],
};

const organizationId = "widefleet";

const identity = (fields: { name: string; source: string }[] = []) =>
  companyIdentity.parse({
    provider: { type: "google" },
    management: { clientId: "login", clientSecret: "login-secret" },
    directory: {
      clientId: "directory",
      clientSecret: "directory-secret",
      fields,
      grant: {
        refreshToken: "refresh",
        account: "admin@example.test",
        customerId: "C0123",
      },
    },
  });

const ada = {
  id: "1001",
  primaryEmail: "ada@example.test",
  name: { fullName: "Ada Lovelace" },
  organizations: [
    { title: "Analyst", department: "Research" },
    { title: "Engineer", department: "Engines", costCenter: "4711", primary: true },
  ],
  externalIds: [
    { type: "login_id", value: "ada" },
    { type: "organization", value: "P-17" },
  ],
  relations: [{ type: "manager", value: "charles@example.test" }],
  customSchemas: { HR: { number: 42, sites: [{ value: "Berlin" }, { value: "Hamburg" }] } },
};

const finance = {
  groupKey: { id: "finance@example.test" },
  displayName: "Finance",
  description: "Pays the bills",
};

type Handler = (url: URL) => Response | Promise<Response>;

const google = (handler: Handler) => {
  const requests: URL[] = [];
  const tokens: string[] = [];

  const request = async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = new Request(input, init);
    const url = new URL(call.url);

    if (url.href === "https://oauth2.googleapis.com/token") {
      tokens.push(new URLSearchParams(await call.text()).get("refresh_token") ?? "");

      return Response.json({ access_token: "access", expires_in: 3600 });
    }

    expect(call.headers.get("authorization")).toBe("Bearer access");
    requests.push(url);

    return handler(url);
  };

  return { request, requests, tokens };
};

describe("Google Workspace directory", () => {
  it("lists the domain's active people a page at a time with their primary organization", async () => {
    const service = google((url) =>
      url.searchParams.get("pageToken")
        ? Response.json({ users: [] })
        : Response.json({ users: [ada], nextPageToken: "page-2" }),
    );

    const directory = createDirectory(async () => identity(), noMembers, service.request);

    const first = (
      await directory.people.search(organizationId, { query: "Ada Lo", limit: 1 })
    ).unwrap();

    expect(first.people).toEqual([
      {
        id: "1001",
        name: "Ada Lovelace",
        email: "ada@example.test",
        jobTitle: "Engineer",
        department: "Engines",
        picture: "/oauth2/pictures/1001",
        fields: {},
      },
    ]);

    const [listed] = service.requests;
    expect(listed?.origin + (listed?.pathname ?? "")).toBe(
      "https://admin.googleapis.com/admin/directory/v1/users",
    );
    expect(Object.fromEntries(listed?.searchParams ?? [])).toEqual({
      customer: "my_customer",
      maxResults: "1",
      orderBy: "givenName",
      projection: "basic",
      viewType: "admin_view",
      query: "isSuspended=false isArchived=false 'Ada' 'Lo'",
    });

    // A cursor continues only its own search.
    const crossed = await directory.people.search(organizationId, {
      query: "Grace",
      limit: 1,
      cursor: first.cursor ?? "",
    });

    expect(crossed.isErr() && crossed.error.message).toBe(
      "The cursor is not valid for this search; search again.",
    );

    const second = (
      await directory.people.search(organizationId, {
        query: "Ada Lo",
        limit: 1,
        cursor: first.cursor ?? "",
      })
    ).unwrap();

    expect(second).toEqual({ people: [], cursor: null });
    expect(service.requests.at(-1)?.searchParams.get("pageToken")).toBe("page-2");

    // The token from the refresh token serves every request until it expires.
    expect(service.tokens).toEqual(["refresh"]);
  });

  it("looks up people by their Google account IDs and leaves out unknown ones", async () => {
    const service = google((url) =>
      url.pathname.endsWith("/1001")
        ? Response.json(ada)
        : Response.json({ error: { code: 404 } }, { status: 404 }),
    );

    const directory = createDirectory(async () => identity(), noMembers, service.request);

    const result = (
      await directory.people.lookup(organizationId, {
        ids: ["9999", "not-an-id", "1001", "1001"],
      })
    ).unwrap();

    expect(result.people.map(({ id }) => id)).toEqual(["1001"]);
    // Only account numbers are asked for, each once.
    expect(service.requests.map((url) => url.pathname)).toEqual([
      "/admin/directory/v1/users/9999",
      "/admin/directory/v1/users/1001",
    ]);
  });

  it("reads configured person fields from lists, primary entries and custom schemas", async () => {
    expect(googleField(ada, "externalIds.organization")).toBe("P-17");
    expect(googleField(ada, "organizations.costCenter")).toBe("4711");
    expect(googleField(ada, "relations.manager")).toBe("charles@example.test");
    expect(googleField(ada, "customSchemas.HR.number")).toBe("42");
    expect(googleField(ada, "customSchemas.HR.sites")).toBe(
      JSON.stringify([{ value: "Berlin" }, { value: "Hamburg" }]),
    );
    expect(googleField(ada, "externalIds.missing")).toBeNull();
    expect(googleField(ada, "unknown")).toBeNull();

    const service = google(() => Response.json({ users: [ada] }));

    const directory = createDirectory(
      async () =>
        identity([
          { name: "personnelNumber", source: "externalIds.organization" },
          { name: "hrNumber", source: "customSchemas.HR.number" },
          { name: "costCenter", source: "organizations.costCenter" },
        ]),
      noMembers,
      service.request,
    );

    const [person] = (await directory.people.search(organizationId, { limit: 5 })).unwrap().people;
    expect(person?.fields).toEqual({ personnelNumber: "P-17", hrNumber: "42", costCenter: "4711" });
    // Custom schema fields come only with the full projection.
    expect(service.requests[0]?.searchParams.get("projection")).toBe("full");
  });

  it("searches the customer's groups by name and looks them up by email address", async () => {
    const service = google((url) => {
      if (url.pathname === "/v1/groups:search")
        return Response.json({ groups: [finance], nextPageToken: "groups-2" });

      // Cloud Identity answers the lookup of a group that does not exist as forbidden.
      if (url.pathname === "/v1/groups:lookup")
        return url.searchParams.get("groupKey.id") === "Finance@example.test"
          ? Response.json({ name: "groups/abc" })
          : Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 });

      if (url.pathname === "/v1/groups/abc") return Response.json(finance);

      throw new Error(`Unexpected request ${url.href}`);
    });

    const directory = createDirectory(async () => identity(), noMembers, service.request);

    const page = (
      await directory.groups.search(organizationId, { query: "Fin", limit: 10 })
    ).unwrap();

    expect(page.groups).toEqual([
      {
        id: "finance@example.test",
        name: "Finance",
        description: "Pays the bills",
        source: "Google Workspace",
      },
    ]);
    expect(page.cursor).not.toBeNull();
    expect(service.requests[0]?.searchParams.get("query")).toBe(
      "parent == 'customers/C0123' && 'cloudidentity.googleapis.com/groups.discussion_forum' in labels && display_name.contains(\"Fin\")",
    );

    const found = (
      await directory.groups.lookup(organizationId, {
        ids: ["Finance@example.test", "missing@example.test"],
      })
    ).unwrap();

    // Apps keep the address sign-in reported, in any case.
    expect(found.groups.map(({ id }) => id)).toEqual(["finance@example.test"]);

    // A pasted address is read as the group's own address.
    expect(
      (await directory.groups.lookup(organizationId, { ids: ["Finance@example.test"] })).unwrap()
        .groups[0]?.id,
    ).toBe("finance@example.test");
    expect(
      (await directory.groups.lookup(organizationId, { ids: ["missing@example.test"] })).unwrap(),
    ).toEqual({ groups: [] });
  });

  it("lists the direct people of the customer's group, active accounts of the customer only", async () => {
    const users = new Map([
      ["ada@example.test", { ...ada, customerId: "C0123" }],
      ["guest@other.test", { id: "2001", primaryEmail: "guest@other.test", customerId: "C999" }],
      [
        "old@example.test",
        { id: "1009", primaryEmail: "old@example.test", customerId: "C0123", suspended: true },
      ],
    ]);

    const service = google((url) => {
      if (url.pathname === "/v1/groups:lookup")
        return Response.json({
          name:
            url.searchParams.get("groupKey.id") === "finance@example.test"
              ? "groups/abc"
              : "groups/foreign",
        });

      if (url.pathname === "/v1/groups/abc")
        return Response.json({ ...finance, parent: "customers/C0123" });

      if (url.pathname === "/v1/groups/foreign")
        return Response.json({ ...finance, parent: "customers/C999" });

      if (url.pathname === "/v1/groups/abc/memberships")
        return Response.json({
          memberships: [
            { preferredMemberKey: { id: "ada@example.test" }, type: "USER" },
            { preferredMemberKey: { id: "team@example.test" }, type: "GROUP" },
            { preferredMemberKey: { id: "guest@other.test" }, type: "USER" },
            { preferredMemberKey: { id: "old@example.test" }, type: "USER" },
            { preferredMemberKey: { id: "gone@example.test" }, type: "USER" },
          ],
          nextPageToken: "members-2",
        });

      // Google searches the customer's active accounts and finds nobody for other addresses.
      if (url.pathname === "/admin/directory/v1/users") {
        const email = /^email='(.+)' isSuspended=false isArchived=false$/.exec(
          url.searchParams.get("query") ?? "",
        )?.[1];

        const user = users.get(email ?? "");

        return Response.json(
          user?.customerId === "C0123" && user.suspended !== true ? { users: [user] } : {},
        );
      }

      throw new Error(`Unexpected request ${url.href}`);
    });

    const directory = createDirectory(async () => identity(), noMembers, service.request);

    const page = (
      await directory.groups.members(organizationId, { id: "finance@example.test", limit: 25 })
    ).unwrap();

    expect(page.people.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: "1001", name: "Ada Lovelace" },
    ]);
    expect(page.cursor).not.toBeNull();

    const memberships = service.requests.find(({ pathname }) => pathname.endsWith("/memberships"));
    expect(memberships?.searchParams.get("view")).toBe("FULL");
    expect(memberships?.searchParams.get("pageSize")).toBe("25");
    expect(
      service.requests
        .find(({ pathname }) => pathname === "/admin/directory/v1/users")
        ?.searchParams.get("customer"),
    ).toBe("my_customer");

    // A group of another Google customer has no members here.
    expect(
      (
        await directory.groups.members(organizationId, { id: "other@example.test", limit: 25 })
      ).unwrap(),
    ).toEqual({ people: [], cursor: null });
  });

  it("tells administrators how to fix a refused connection", async () => {
    const disabled = (service: string) =>
      Response.json(
        {
          error: {
            code: 403,
            status: "PERMISSION_DENIED",
            details: [
              {
                "@type": "type.googleapis.com/google.rpc.ErrorInfo",
                reason: "SERVICE_DISABLED",
                metadata: { service },
              },
            ],
          },
        },
        { status: 403 },
      );

    const failure = async (handler: Handler, read: "people" | "groups") => {
      const directory = createDirectory(async () => identity(), noMembers, google(handler).request);

      const result =
        read === "people"
          ? await directory.people.search(organizationId, { limit: 5 })
          : await directory.groups.search(organizationId, { limit: 5 });

      return result.isErr() ? result.error.message : null;
    };

    expect(await failure(() => disabled("admin.googleapis.com"), "people")).toBe(
      "Enable the Admin SDK API in the Google Cloud project of the directory client.",
    );
    expect(await failure(() => disabled("cloudidentity.googleapis.com"), "groups")).toBe(
      "Enable the Cloud Identity API in the Google Cloud project of the directory client.",
    );
    expect(
      await failure(() => Response.json({ error: { code: 403 } }, { status: 403 }), "people"),
    ).toBe(
      "admin@example.test cannot read the users of Google Workspace. Give that account an administrator role that can read users and groups.",
    );

    // Google also answers 403 when a quota is used up.
    expect(
      await failure(
        () =>
          Response.json(
            { error: { code: 403, errors: [{ reason: "userRateLimitExceeded" }] } },
            { status: 403 },
          ),
        "people",
      ),
    ).toBe("The Google Workspace directory is busy. Try again in a minute.");

    const revoked = createDirectory(
      async () => identity(),
      noMembers,
      async () => Response.json({ error: "invalid_grant" }, { status: 400 }),
    );

    const result = await revoked.people.search(organizationId, { limit: 5 });
    expect(result.isErr() && result.error.message).toBe(
      "The Google Workspace access of admin@example.test has ended. Ask an administrator to connect the directory again.",
    );
  });
});

it("matches only requested direct Workspace groups for the linked account", async () => {
  const client = google((url) => {
    if (url.pathname.endsWith("/users/1001")) return Response.json(ada);
    expect(url.pathname).toBe("/v1/groups/-/memberships:searchDirectGroups");
    expect(url.searchParams.get("query")).toContain('member_key_id == "ada@example.test"');

    return Response.json(
      url.searchParams.get("pageToken") === "next"
        ? { memberships: [finance] }
        : { memberships: [{ groupKey: { id: "other@example.test" } }], nextPageToken: "next" },
    );
  });

  const config = identity();
  const directory = createDirectory(async () => config, noMembers, client.request);
  const check = () => directory.groups.memberships(organizationId, ada.id, [finance.groupKey.id]);
  expect((await check()).unwrap()).toEqual([]);
  expect(client.requests).toHaveLength(0);
  config.scopes = [googleGroupsScope];
  expect((await check()).unwrap()).toEqual([finance.groupKey.id]);
  expect(client.requests).toHaveLength(3);
});
