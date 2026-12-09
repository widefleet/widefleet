import { error } from "@sveltejs/kit";
import { sessionSignIn } from "#server/identity";
import { logoVersion, readOrganizationLogo } from "#server/organization-logos";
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

  const logo = organizations.find((entry) => entry.id === params.organizationId)?.logo;
  const version = logo && logoVersion(logo);

  if (!version) error(404, "Logo not found");
  const etag = `"${version}"`;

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

  const stored = queryValue(
    await readOrganizationLogo(runtime.storage, params.organizationId, version),
  );

  if (!stored) error(404, "Logo not found");

  return new Response(Buffer.from(stored.bytes), {
    headers: { ...headers, "content-type": stored.contentType },
  });
};
