import { hostRequest } from "./host-protocol.ts";
import { authority, lookupServingApp } from "./host-lookup.ts";
import { reportRuntimeException } from "./runtime-errors.ts";
import type { WorkerIdentity } from "./runtime-extension.ts";
import type { ParentEnvironment } from "./types.ts";

/**
 * The app version serving a hostname, or null when the hostname was never
 * published or its app was removed.
 */
export const servingApp = async (
  environment: ParentEnvironment,
  hostname: string,
  identity: Partial<Pick<WorkerIdentity, "appId" | "organizationId">> = {},
) => {
  try {
    return await lookupServingApp(environment, hostname);
  } catch (cause) {
    reportRuntimeException(cause, environment, { operation: "read_host", ...identity });
    throw cause;
  }
};

/** Handles the control plane's reads and commits of host publications. */
export const manageHosts = async (request: Request, environment: ParentEnvironment) => {
  const namespace = environment.WIDEFLEET_HOSTS;

  if (!namespace) return new Response(null, { status: 404 });

  if (request.method !== "POST") return new Response(null, { status: 405 });
  const input = hostRequest.safeParse(await request.json());

  if (!input.success) return Response.json({ error: input.error.message }, { status: 400 });

  if (input.data.action === "transfer")
    return Response.json({
      record: await authority(namespace, environment, input.data.hostname).transfer(
        input.data.hostname,
      ),
    });

  if (input.data.action === "read")
    return Response.json({
      record: await authority(namespace, environment, input.data.hostname).lookup(
        input.data.hostname,
      ),
    });

  return Response.json(
    await authority(namespace, environment, input.data.hostname).commit(
      input.data.hostname,
      input.data.expected,
      input.data.publication,
    ),
  );
};
