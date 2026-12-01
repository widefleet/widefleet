import { scopes } from "./auth.ts";

// The HubSpot project an administrator uploads with HubSpot's CLI to create
// the organization's HubSpot app: a privately distributed OAuth app with
// user-level access, so each person acts with their own HubSpot permissions.
// HubSpot reads `hsproject.json` at the project's root and the app's
// configuration from `src/app/app-hsmeta.json`.

/** The project's top-level configuration. */
export const hsproject = { name: "widefleet-hubspot", srcDir: "src", platformVersion: "2026.09" };

/** The app's configuration, with this app's callback as its redirect URL. */
export const appConfiguration = (origin: string) => ({
  uid: "widefleet_hubspot",
  type: "app",
  config: {
    name: "Widefleet",
    description:
      "Lets your organization's agents and apps on Widefleet use HubSpot for each person who connects, with their own HubSpot permissions.",
    distribution: "private",
    isUserLevel: true,
    auth: {
      type: "oauth",
      redirectUrls: [`${origin}/auth/callback/hubspot`],
      requiredScopes: ["oauth"],
      optionalScopes: [...scopes],
      conditionallyRequiredScopes: [],
    },
    // HubSpot requires the field; the app makes no calls from inside HubSpot.
    permittedUrls: { fetch: [], iframe: [], img: [] },
  },
});

/** Serves one of the project's files for download, or null for other paths. */
export const projectFile = (pathname: string, origin: string) => {
  const file =
    pathname === "/setup/hsproject.json"
      ? hsproject
      : pathname === "/setup/app-hsmeta.json"
        ? appConfiguration(origin)
        : null;

  if (!file) return null;

  return new Response(`${JSON.stringify(file, null, 2)}\n`, {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="${pathname.slice("/setup/".length)}"`,
      "cache-control": "no-store",
    },
  });
};
