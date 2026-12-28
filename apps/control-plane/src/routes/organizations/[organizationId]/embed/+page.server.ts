import { embeddedHome } from "#server/embedded-home";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ params, locals, setHeaders }) => {
  const { origins, authOrigin } = await embeddedHome(await locals.runtime(), params.organizationId);
  setHeaders({
    "content-security-policy": "frame-ancestors " + origins.join(" "),
    "referrer-policy": "no-referrer",
  });

  return { origins, authOrigin };
};
