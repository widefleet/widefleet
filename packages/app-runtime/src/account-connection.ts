import {
  accountConnectionPath,
  connectionReturn,
  hasAppAccess,
  userConnectionEntrypoint,
  type appCaller,
} from "@platform/contracts";
import type { z } from "zod";
import { appTarget } from "./service-target.ts";
import { userConnection } from "./user-connections.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";

const headers = { "cache-control": "no-store", "referrer-policy": "no-referrer" };

/** Why connecting did not finish, as the person's return page receives it in `connectionError`. */
type ConnectionError = "access" | "failed";

// The page of the app the person opened the link from, or the app's start page.
const returnPage = (request: Request, origin: string) => {
  try {
    const page = new URL(request.headers.get("referer") ?? "");

    if (page.origin === new URL(origin).origin)
      return connectionReturn(origin, `${page.pathname}${page.search}`) ?? new URL("/", origin);
  } catch {
    // Without a usable referrer, the person returns to the start page.
  }

  return new URL("/", origin);
};

/**
 * Sends the signed-in person to connect their account in the connector the app binds as the
 * path's name, then back to the page they came from. Only pages of this app are destinations,
 * and the ticket is made on this request, so the link never expires. When connecting cannot
 * start, they come back at once with the reason in `connectionError`.
 */
export const connectAccount = async (
  request: Request,
  environment: ParentEnvironment,
  context: ExecutionContext,
  app: PublishedApp,
  caller: z.infer<typeof appCaller>,
) => {
  const url = new URL(request.url);
  const name = url.pathname.slice(accountConnectionPath.length);
  const grant = Object.hasOwn(app.capabilities, name) ? app.capabilities[name] : undefined;
  const destination = returnPage(request, app.origin ?? `https://${app.hostname}`);

  const redirect = (location: string) =>
    new Response(null, { status: 303, headers: { ...headers, location } });

  const back = (error: ConnectionError) => {
    destination.searchParams.set("connectionError", error);

    return redirect(destination.href);
  };

  try {
    const target = grant
      ? await appTarget(environment, grant.organizationId, grant.hostname, userConnectionEntrypoint)
      : null;

    if (!grant || !target || target.app.appId !== grant.app) return back("failed");

    // The auth proxy applies the connector's access rule when the browser opens it; check it here
    // instead, so the person stays in the app.
    const groups = (request.headers.get("x-auth-request-groups") ?? "").split(",").filter(Boolean);

    if (!hasAppAccess(target.route.access, { ...caller, groups })) return back("access");

    const connection = userConnection(
      environment,
      context,
      target.app,
      grant.organizationId,
      caller,
    );

    return redirect((await connection.prepare(destination.href)).url);
  } catch {
    // Connector errors can contain provider data or credentials. Do not relay them.
    return back("failed");
  }
};
