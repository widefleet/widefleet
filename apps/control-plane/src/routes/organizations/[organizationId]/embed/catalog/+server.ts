import { json } from "@sveltejs/kit";
import { embeddedHome } from "#server/embedded-home";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ params, locals, request }) =>
  (await embeddedHome(await locals.runtime(), params.organizationId)).signIn(request);

export const GET: RequestHandler = async ({ params, locals, request }) => {
  const home = await embeddedHome(await locals.runtime(), params.organizationId);
  const { apps, name } = await home.catalog(request);

  return json({ apps, name }, { headers: { "cache-control": "private, no-store" } });
};
