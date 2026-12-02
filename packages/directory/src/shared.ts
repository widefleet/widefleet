import { base64url } from "jose";
import { z } from "zod";

/**
 * The organization's directory cannot answer. Its message explains why and is safe to show
 * to agents, apps and the people using them.
 */
export class DirectoryError extends Error {
  override name = "DirectoryError";
}

export const invalidCursor = () =>
  new DirectoryError("The cursor is not valid for this search; search again.");

// A cursor continues one search: it repeats the list, query and group it was issued for, the
// search's total and a page of Graph's own list, Google's page token or an offset into
// Widefleet's records.
const cursorState = z.strictObject({
  list: z.enum(["people", "groups"]),
  query: z.string().nullable(),
  group: z.string().nullable(),
  total: z.number().int().min(0).optional(),
  next: z.url().optional(),
  token: z.string().min(1).max(4096).optional(),
  offset: z.number().int().min(0).optional(),
});

export type List = z.infer<typeof cursorState>["list"];

/** The search a cursor continues. */
export type Search = { query?: string | undefined; group?: string | undefined };

export const writeCursor = (
  list: List,
  { query, group }: Search,
  page: Omit<z.infer<typeof cursorState>, "list" | "query" | "group">,
) =>
  base64url.encode(JSON.stringify({ list, query: query ?? null, group: group ?? null, ...page }));

/** The state of a cursor issued for this search. */
export const readCursor = (cursor: string, list: List, { query, group }: Search) => {
  let state: z.infer<typeof cursorState> | undefined;

  try {
    state = cursorState.safeParse(
      JSON.parse(new TextDecoder().decode(base64url.decode(cursor))),
    ).data;
  } catch {
    throw invalidCursor();
  }

  if (
    !state ||
    state.list !== list ||
    state.query !== (query ?? null) ||
    state.group !== (group ?? null)
  )
    throw invalidCursor();

  return state;
};

/** Where a page of Widefleet's own records continues. */
export const readOffset = (cursor: string | undefined, list: List, search: Search) => {
  if (!cursor) return 0;
  const { offset } = readCursor(cursor, list, search);

  if (offset === undefined) throw invalidCursor();

  return offset;
};

// Apps receive scalar values as text and structured values as JSON.
export const fieldValue = z
  .union([
    z.string(),
    z.number().transform(String),
    z.boolean().transform(String),
    z.json().transform((value) => JSON.stringify(value)),
  ])
  .nullable()
  .optional()
  .transform((value) => value ?? null);

// Workers accept only "follow" and "manual" redirects. With "manual", a redirect fails the
// status checks below, so credentials never leave the directory's own endpoints.
export const noRedirect = "manual";

// Cleanup never delays or replaces the error a failed request reports.
export const releaseBody = (response: Response) => {
  void response.body?.cancel().catch(() => undefined);
};

export type AccessToken = { value: string; expiresAt: number };

/** Where a directory keeps its Graph token between calls. */
export type TokenStore = {
  read(): AccessToken | undefined;
  write(token: AccessToken | undefined): void;
};

export const memoryTokens = (): TokenStore => {
  let token: AccessToken | undefined;

  return {
    read: () => token,
    write: (next) => {
      token = next;
    },
  };
};
