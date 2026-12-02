import { describe, expect, it } from "vitest";
import { companyIdentity } from "../src/lib/server/company-identity.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { googleField } from "@platform/directory";

const noMembers = {
  search: async () => ({ people: [], total: 0 }),
  teams: async () => [],
  teamsById: async () => [],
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

    expect(second).toEqual({ people: [], total: null, cursor: null });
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

  it("lists a group's direct members, the people sign-in reports it for", async () => {
    const grace = {
      id: "1002",
      primaryEmail: "grace@example.test",
      name: { fullName: "Grace Hopper" },
    };

    const gone = { ...grace, id: "1003", primaryEmail: "gone@example.test", suspended: true };

    // People of the Workspace's other domains sign in too.
    const branch = {
      ...grace,
      id: "1004",
      primaryEmail: "lin@branch.example.test",
      name: { fullName: "Lin Wei" },
    };

    const service = google((url) => {
      if (url.pathname === "/v1/groups:lookup")
        return url.searchParams.get("groupKey.id") === "finance@example.test"
          ? Response.json({ name: "groups/abc" })
          : Response.json({ error: { code: 403, status: "PERMISSION_DENIED" } }, { status: 403 });

      if (url.pathname === "/v1/groups/abc/memberships")
        return url.searchParams.get("pageToken")
          ? Response.json({
              memberships: [{ preferredMemberKey: { id: "grace@example.test" }, type: "USER" }],
            })
          : Response.json({
              memberships: [
                { preferredMemberKey: { id: "ada@example.test" }, type: "USER" },
                { preferredMemberKey: { id: "auditors@example.test" }, type: "GROUP" },
                { preferredMemberKey: { id: "gone@example.test" }, type: "USER" },
                { preferredMemberKey: { id: "guest@elsewhere.test" }, type: "USER" },
                { preferredMemberKey: { id: "lin@branch.example.test" }, type: "USER" },
              ],
              nextPageToken: "members-2",
            });

      const user = {
        "ada@example.test": ada,
        "grace@example.test": grace,
        "gone@example.test": gone,
        "lin@branch.example.test": branch,
      }[decodeURIComponent(url.pathname.split("/").at(-1) ?? "")];

      if (url.pathname.startsWith("/admin/directory/v1/users/"))
        return user ? Response.json(user) : new Response(null, { status: 404 });

      throw new Error(`Unexpected request ${url.href}`);
    });

    const directory = createDirectory(async () => identity(), noMembers, service.request);

    const first = (
      await directory.people.search(organizationId, { group: "finance@example.test", limit: 4 })
    ).unwrap();

    // Nested groups, suspended people and guests from outside the Workspace are left out; Google
    // does not count the members.
    expect(first.people.map(({ name }) => name)).toEqual(["Ada Lovelace", "Lin Wei"]);
    expect(first.total).toBeNull();
    expect(
      Object.fromEntries(
        service.requests.find(({ pathname }) => pathname.endsWith("/memberships"))?.searchParams ??
          [],
      ),
    ).toEqual({ view: "FULL", pageSize: "4" });

    expect(
      (
        await directory.people.search(organizationId, {
          group: "finance@example.test",
          limit: 4,
          cursor: first.cursor ?? "",
        })
      ).unwrap(),
    ).toEqual({
      people: [expect.objectContaining({ id: "1002", name: "Grace Hopper" })],
      total: null,
      cursor: null,
    });

    // Google cannot search a group's members.
    const searched = await directory.people.search(organizationId, {
      group: "finance@example.test",
      query: "lovel",
      limit: 4,
    });

    expect(searched.isErr() && searched.error.message).toBe(
      "Google Workspace lists a group's members without a search. Leave out the query.",
    );

    expect(
      (
        await directory.people.search(organizationId, { group: "missing@example.test", limit: 4 })
      ).unwrap(),
    ).toEqual({ people: [], total: null, cursor: null });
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
