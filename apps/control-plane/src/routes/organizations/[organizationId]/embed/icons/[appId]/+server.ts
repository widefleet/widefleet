import { error } from "@sveltejs/kit";
import { identifier } from "@platform/contracts";
import { embeddedHome } from "#server/embedded-home";
import { iconResponse, readAppIcon } from "#server/app-icons";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals, request }) => {
  if (!identifier.safeParse(params.appId).success) error(404, "Unknown app");
  const runtime = await locals.runtime();
  const home = await embeddedHome(runtime, params.organizationId);
  const { principal, apps } = await home.catalog(request, params.appId);

  if (!apps.some((app) => app.id === params.appId)) error(404, "Unknown app");
  const result = await readAppIcon(runtime.database.db, runtime.storage, principal, params.appId);

  if (result.isErr() || !result.value.icon) error(404, "Icon unavailable");

  return iconResponse(result.value.icon, "private, no-store");
};
