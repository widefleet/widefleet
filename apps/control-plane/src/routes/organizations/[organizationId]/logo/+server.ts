import { error } from "@sveltejs/kit";
import { sessionSignIn } from "#server/identity";
import { readOrganizationLogo } from "#server/organization-logos";
import { queryValue } from "#server/remote-support";
import { getRuntime } from "#server/runtime";
import type { RequestHandler } from "./$types";

// Members see the logos of their organizations, including one whose company sign-in they
// have not completed in this session: the organization chooser lists it too.
export const GET: RequestHandler = async ({ params, locals, request }) => {
  const { user, session } = locals;

  if (!user || !session) error(401, "Sign in to see this logo.");
  const runtime = await getRuntime();

  const organizations = queryValue(
    await runtime.identity.listOrganizations(sessionSignIn(user, session)),
  );

  const logo = queryValue(
    await readOrganizationLogo(
      runtime.database.db,
      runtime.storage,
      { organizations },
      params.organizationId,
    ),
  );

  if (!logo) error(404, "Logo not found");
  const etag = `"${logo.version}"`;

  // Each check repeats the membership check above, like profile pictures.
  const headers = {
    etag,
    "cache-control": "private, no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
  };

  if (request.headers.get("if-none-match") === etag)
    return new Response(null, { status: 304, headers });

  return new Response(Buffer.from(logo.bytes), {
    headers: { ...headers, "content-type": logo.contentType },
  });
};
