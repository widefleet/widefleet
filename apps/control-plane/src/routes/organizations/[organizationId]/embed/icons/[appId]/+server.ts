import { error } from "@sveltejs/kit";
import { identifier } from "@platform/contracts";
import { embeddedHome } from "#server/embedded-home";
import { iconResponse } from "#server/app-icons";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ params, locals, request }) => {
  if (!identifier.safeParse(params.appId).success) error(404, "Unknown app");
  const home = await embeddedHome(await locals.runtime(), params.organizationId);
  const result = await home.icon(request, params.appId);

  if (result.isErr() || !result.value.icon) error(404, "Icon unavailable");

  return iconResponse(result.value.icon, "private, no-store");
};
