import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestEnvironment } from "./environment.ts";
import { member, organization, team } from "../src/lib/server/auth-schema.ts";
import { companyIdentity } from "../src/lib/server/company-identity.ts";
import { createDirectory } from "../src/lib/server/directory.ts";
import { createMemberDirectory } from "../src/lib/server/member-directory.ts";

describe("people of organizations whose apps sign in through Widefleet", () => {
  let environment: Awaited<ReturnType<typeof createTestEnvironment>>;
  const organizationId = crypto.randomUUID();
  const otherOrganizationId = crypto.randomUUID();

  const people: Record<"ada" | "alan" | "grace" | "unverified" | "elsewhere", string> = {
    ada: "",
    alan: "",
    grace: "",
    unverified: "",
    elsewhere: "",
  };

  beforeAll(async () => {
    environment = await createTestEnvironment();

    for (const [id, name] of [
      [organizationId, "People fixture"],
      [otherOrganizationId, "Other fixture"],
    ] as const)
      await environment.database.db
        .insert(organization)
        .values({ id, slug: `people-${id}`, name, createdAt: new Date() });

    for (const [key, name, verified, organizationOf] of [
      ["ada", "Ada Lovelace", true, organizationId],
      ["alan", "Alan Turing", true, organizationId],
      ["grace", "Grace Hopper", true, organizationId],
      ["unverified", "Ada Unverified", false, organizationId],
      ["elsewhere", "Ada Elsewhere", true, otherOrganizationId],
    ] as const) {
      const user = environment.users.createUser({
        name,
        email: `${key}-${organizationId}@example.test`,
        emailVerified: verified,
      });

      await environment.users.saveUser(user);
      people[key] = user.id;
      await environment.database.db.insert(member).values({
        id: crypto.randomUUID(),
        organizationId: organizationOf,
        userId: user.id,
        role: "member",
        createdAt: new Date(),
      });
    }
  });

  afterAll(async () => {
    await environment?.close();
  });

  const directory = () =>
    createDirectory(
      async () => null,
      createMemberDirectory(environment.database.db),
      () => {
        throw new Error("Members are read without a directory request");
      },
    );

  const person = (key: keyof typeof people, name: string) => ({
    id: people[key],
    name,
    email: `${key}-${organizationId}@example.test`,
    jobTitle: null,
    department: null,
    picture: `/oauth2/pictures/${people[key]}`,
    fields: {},
  });

  it("lists verified members under the user IDs apps receive, a page at a time", async () => {
    const people = directory().people;

    const first = await people.search(organizationId, { limit: 2 });
    expect(first.unwrap().people).toEqual([
      person("ada", "Ada Lovelace"),
      person("alan", "Alan Turing"),
    ]);

    const cursor = first.unwrap().cursor ?? undefined;
    expect(cursor).toBeDefined();

    expect((await people.search(organizationId, { limit: 2, cursor })).unwrap()).toEqual({
      people: [person("grace", "Grace Hopper")],
      cursor: null,
    });

    expect((await people.search(organizationId, { query: "ada", limit: 25 })).unwrap()).toEqual({
      people: [person("ada", "Ada Lovelace")],
      cursor: null,
    });

    const elsewhere = await people.search(organizationId, { query: "grace", limit: 2, cursor });
    expect(elsewhere.isErr()).toBe(true);

    const invalid = await people.search(organizationId, { limit: 2, cursor: "not-a-cursor" });
    expect(invalid.isErr() && invalid.error.message).toBe(
      "The cursor is not valid for this search; search again.",
    );
  });

  it("finds members by ID, in the requested order, and leaves out everyone else", async () => {
    const found = await directory().people.lookup(organizationId, {
      ids: [people.grace, people.unverified, people.elsewhere, people.ada, "unknown"],
    });

    expect(found.unwrap()).toEqual({
      people: [person("grace", "Grace Hopper"), person("ada", "Ada Lovelace")],
    });
  });

  it("lists the organization's teams as groups for app access and app code", async () => {
    const [purchasing, sales, foreign] = [
      crypto.randomUUID(),
      crypto.randomUUID(),
      crypto.randomUUID(),
    ];

    await environment.database.db.insert(team).values([
      { id: purchasing, name: "Purchasing", organizationId, createdAt: new Date() },
      { id: sales, name: "Sales", organizationId, createdAt: new Date() },
      {
        id: foreign,
        name: "Purchasing elsewhere",
        organizationId: otherOrganizationId,
        createdAt: new Date(),
      },
    ]);

    const group = (id: string, name: string) => ({
      id,
      name,
      description: null,
      source: "Widefleet",
    });

    const first = (await directory().groups.search(organizationId, { limit: 1 })).unwrap();
    expect(first.groups).toEqual([group(purchasing, "Purchasing")]);

    expect(
      (
        await directory().groups.search(organizationId, { limit: 1, cursor: first.cursor ?? "" })
      ).unwrap(),
    ).toEqual({ groups: [group(sales, "Sales")], cursor: null });

    expect(
      (await directory().groups.search(organizationId, { query: "purch", limit: 5 })).unwrap(),
    ).toEqual({
      groups: [group(purchasing, "Purchasing")],
      cursor: null,
    });

    // Apps search and name the same teams at run time.
    const groups = directory().groups;
    expect((await groups.search(organizationId, { query: "sal", limit: 5 })).unwrap()).toEqual({
      groups: [group(sales, "Sales")],
      cursor: null,
    });

    // A cursor continues only the list it came from.
    const page = (await directory().people.search(organizationId, { limit: 1 })).unwrap();
    const crossed = await groups.search(organizationId, { limit: 1, cursor: page.cursor ?? "" });
    expect(crossed.isErr() && crossed.error.message).toBe(
      "The cursor is not valid for this search; search again.",
    );

    expect(
      (
        await groups.lookup(organizationId, { ids: [sales, foreign, "unknown", purchasing] })
      ).unwrap(),
    ).toEqual({ groups: [group(sales, "Sales"), group(purchasing, "Purchasing")] });
  });

  it("names the providers whose people and groups apps cannot list yet", async () => {
    for (const [provider, people, groups] of [
      [
        { type: "google", domain: "example.test" },
        "The directory cannot list Google Workspace people yet.",
        "The directory cannot list Google Workspace groups yet. Apps receive each group as its email address, so use that address as the group's ID.",
      ],
      [
        { type: "oidc", issuer: "https://login.example.test", label: "Login" },
        "The directory is not available for this company sign-in provider.",
        "The directory is not available for this company sign-in provider.",
      ],
    ] as const) {
      const identity = companyIdentity.parse({
        provider,
        management: { clientId: "login", clientSecret: "synthetic-secret" },
      });

      const directory = createDirectory(
        async () => identity,
        createMemberDirectory(environment.database.db),
      );

      const listed = await directory.people.search(organizationId, { limit: 5 });
      expect(listed.isErr() && listed.error.message).toBe(people);

      const named = await directory.groups.lookup(organizationId, { ids: ["group@example.test"] });
      expect(named.isErr() && named.error.message).toBe(groups);
    }
  });
});
