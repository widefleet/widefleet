import { z } from "zod";

// The internal identity header separates group IDs with commas. Keep each ID
// unambiguous when the app reads its verified identity.
export const appAccessGroup = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine(
    (value) =>
      !value.includes(",") &&
      Array.from(value).every((character) => {
        const code = character.charCodeAt(0);

        return code >= 32 && code !== 127;
      }),
    "Use a group ID without commas or control characters",
  );

export const appAccessGroups = z
  .array(appAccessGroup)
  .max(100)
  .refine((groups) => new Set(groups).size === groups.length, "Group IDs must be unique");

/**
 * A person an app admits by name: their sign-in identity, as app sign-in reports it. The
 * issuer keeps a grant from meaning someone else after the organization changes its sign-in.
 */
export const appAccessPerson = z.strictObject({
  issuer: z.url(),
  subject: z
    .string()
    .min(1)
    .max(256)
    .refine(
      (value) =>
        value === value.trim() &&
        Array.from(value).every((character) => {
          const code = character.charCodeAt(0);

          return code >= 32 && code !== 127;
        }),
      "Use a person ID without surrounding spaces or control characters",
    ),
});

export const appAccessPeople = z
  .array(appAccessPerson)
  .max(500)
  .refine(
    (people) =>
      new Set(people.map((person) => JSON.stringify([person.issuer, person.subject]))).size ===
      people.length,
    "People must be unique",
  );

export const appAccessSnapshot = z.strictObject({
  revision: z.number().int().nonnegative(),
  groups: appAccessGroups,
  // Routes and service indexes published before people could be named admit none by name.
  people: appAccessPeople.default([]),
});

// Leaving `people` out keeps the people the rule names, as clients that set only groups expect.
// A person without an issuer is named under the issuer the organization's apps sign in with now.
export const appAccessChange = z.strictObject({
  groups: appAccessGroups,
  people: z
    .array(appAccessPerson.partial({ issuer: true }))
    .max(500)
    .optional(),
  revision: z.number().int().nonnegative(),
});

// A change with each person named under an issuer, as it is applied.
export const appAccessUpdate = appAccessChange.extend({ people: appAccessPeople.optional() });

export const appAccessStatus = appAccessSnapshot.extend({
  appliedRevision: z.number().int().nonnegative().nullable(),
  state: z.enum(["saved", "pending", "active", "failed"]),
  error: z.string().nullable(),
});

export const appAccessState = appAccessStatus.extend({
  inheritedFrom: z.uuid().nullable(),
  canManage: z.boolean(),
  previews: z.array(appAccessStatus.extend({ appId: z.uuid(), hostname: z.string() })),
});

/** A rule naming no group and no person admits everyone the organization's sign-in admits. */
export const hasAppAccess = (
  access: { groups: readonly string[]; people: readonly z.infer<typeof appAccessPerson>[] },
  caller: { issuer: string; subject: string; groups: readonly string[] },
) =>
  (access.groups.length === 0 && access.people.length === 0) ||
  access.groups.some((group) => caller.groups.includes(group)) ||
  access.people.some(
    (person) => person.issuer === caller.issuer && person.subject === caller.subject,
  );
