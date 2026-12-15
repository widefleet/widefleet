import { picturePath } from "@platform/contracts";
import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
import { member, team, teamMember, user } from "./auth-schema.ts";
import type { Database } from "./database.ts";
import type { Transaction } from "./transactions.ts";

// A LIKE pattern matching the query anywhere, with its wildcards taken literally.
const contains = (query: string) => `%${query.replaceAll(/[%_\\]/g, "\\$&")}%`;

export const findMembers = (
  database: Database | Transaction,
  organizationId: string,
  search: string,
  offset = 0,
) => {
  const pattern = contains(search);

  return database
    .select({
      id: member.id,
      userId: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      role: member.role,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        or(ilike(user.name, pattern), ilike(user.email, pattern)),
      ),
    )
    .orderBy(asc(user.name), asc(user.id))
    .limit(51)
    .offset(offset);
};

const verifiedMember = (organizationId: string) =>
  and(eq(member.organizationId, organizationId), eq(user.emailVerified, true));

const person = { id: user.id, name: user.name, email: user.email };

// Members have no job details in Widefleet.
const listed = (row: { id: string; name: string; email: string }) => ({
  ...row,
  jobTitle: null,
  department: null,
  picture: picturePath(row.id),
  fields: {},
});

/**
 * The people of an organization whose apps sign in through Widefleet: its members with a
 * verified email, the accounts app sign-in admits, under the user ID apps receive.
 */
export const createMemberDirectory = (database: Database) => ({
  search: async (
    organizationId: string,
    query: string | undefined,
    offset: number,
    limit: number,
  ) => {
    const pattern = query ? contains(query) : null;

    const rows = await database
      .select(person)
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          verifiedMember(organizationId),
          pattern ? or(ilike(user.name, pattern), ilike(user.email, pattern)) : undefined,
        ),
      )
      .orderBy(asc(user.name), asc(user.id))
      .limit(limit + 1)
      .offset(offset);

    return rows.map(listed);
  },
  /** The organization's teams, which apps signed in through Widefleet receive as groups. */
  teams: async (
    organizationId: string,
    query: string | undefined,
    offset: number,
    limit: number,
  ) => {
    const pattern = query ? contains(query) : null;

    return database
      .select({ id: team.id, name: team.name })
      .from(team)
      .where(
        and(
          eq(team.organizationId, organizationId),
          pattern ? ilike(team.name, pattern) : undefined,
        ),
      )
      .orderBy(asc(team.name), asc(team.id))
      .limit(limit + 1)
      .offset(offset);
  },
  /** The verified members in one of the organization's teams, a page at a time. */
  teamMembers: async (organizationId: string, teamId: string, offset: number, limit: number) => {
    const rows = await database
      .select(person)
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .innerJoin(teamMember, eq(teamMember.userId, user.id))
      .innerJoin(team, eq(team.id, teamMember.teamId))
      .where(
        and(
          verifiedMember(organizationId),
          eq(team.id, teamId),
          eq(team.organizationId, organizationId),
        ),
      )
      .orderBy(asc(user.name), asc(user.id))
      .limit(limit + 1)
      .offset(offset);

    return rows.map(listed);
  },
  memberships: async (organizationId: string, subject: string, ids: string[]) => {
    const rows = await database
      .select({ id: team.id })
      .from(teamMember)
      .innerJoin(team, eq(team.id, teamMember.teamId))
      .innerJoin(member, eq(member.userId, teamMember.userId))
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          verifiedMember(organizationId),
          eq(team.organizationId, organizationId),
          eq(teamMember.userId, subject),
          inArray(team.id, ids),
        ),
      );

    return rows.map(({ id }) => id);
  },
  teamsById: async (organizationId: string, ids: string[]) =>
    database
      .select({ id: team.id, name: team.name })
      .from(team)
      .where(and(eq(team.organizationId, organizationId), inArray(team.id, ids))),
  lookup: async (organizationId: string, ids: string[]) => {
    const rows = await database
      .select(person)
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(and(verifiedMember(organizationId), inArray(user.id, ids)));

    return rows.map(listed);
  },
});

export type MemberDirectory = ReturnType<typeof createMemberDirectory>;
