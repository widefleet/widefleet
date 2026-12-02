import { z } from "zod";

export const directoryGroup = z.strictObject({
  /** The ID apps receive in the signed-in user's `groups` for members of this group. */
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(512),
  description: z.string().max(4096).nullable(),
  source: z.string().min(1).max(100),
});

const searchTerm = (subject: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(
      (value) =>
        Array.from(value).every(
          (character) =>
            character.charCodeAt(0) >= 32 &&
            character.charCodeAt(0) !== 127 &&
            !['"', "\\"].includes(character),
        ),
      `Use ${subject} without control characters, quotes or backslashes`,
    );

export const groupSearch = z.strictObject({
  /** Finds groups by name; without it, every group is listed. */
  query: searchTerm("a group name").optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  /** The `cursor` of the previous page, with the same query. */
  cursor: z.string().min(1).max(8192).optional(),
});

export const groupSearchResult = z.strictObject({
  groups: z.array(directoryGroup),
  /** Pass it to read the next page; `null` on the last page. */
  cursor: z.string().nullable(),
});

export const groupLookup = z.strictObject({
  ids: z.array(directoryGroup.shape.id).min(1).max(100),
});

export const groupLookupResult = z.strictObject({
  /** The groups found, in the order of the IDs; unknown IDs are left out. */
  groups: z.array(directoryGroup),
});

/**
 * Where apps load a person's picture, on their own host: the copy their sign-in keeps of the
 * picture the person has with the company's identity provider.
 */
export const picturePath = (id: string) => `/oauth2/pictures/${encodeURIComponent(id)}`;

/** A person in the organization's directory. */
export const directoryPerson = z.strictObject({
  /** The ID apps receive as the signed-in user's `id` when this person opens them. */
  id: z.string().min(1).max(256),
  name: z.string().max(512),
  email: z.string().max(320).nullable(),
  jobTitle: z.string().max(512).nullable(),
  department: z.string().max(512).nullable(),
  /** The person's picture, which answers 404 while there is none to show. */
  picture: z.string().max(1024),
  /** The directory fields an administrator set up, by their names. */
  fields: z.record(z.string(), z.string().max(4096).nullable()),
});

export const peopleSearch = z.strictObject({
  /** Finds people by name or email address; without it, everyone is listed. */
  query: searchTerm("a name or email address").optional(),
  /**
   * Lists only the people app access admits for this group: its members, and in Entra also the
   * members of the groups nested in it. Google Workspace lists them without a `query`.
   */
  group: directoryGroup.shape.id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  /** The `cursor` of the previous page, with the same query. */
  cursor: z.string().min(1).max(8192).optional(),
});

export const peopleSearchResult = z.strictObject({
  people: z.array(directoryPerson),
  /**
   * How many people the search finds on all pages together; `null` when the directory does not
   * count them, as Google Workspace does not.
   */
  total: z.number().int().min(0).nullable(),
  /** Pass it to read the next page; `null` on the last page. */
  cursor: z.string().nullable(),
});

export const peopleLookup = z.strictObject({
  ids: z.array(directoryPerson.shape.id).min(1).max(100),
});

export const peopleLookupResult = z.strictObject({
  /** The people found, in the order of the IDs; unknown IDs are left out. */
  people: z.array(directoryPerson),
});
