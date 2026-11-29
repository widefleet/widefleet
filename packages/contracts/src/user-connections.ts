import { z } from "zod";
import { appCaller } from "./app-caller.ts";
import { organizationIdentifier } from "./organizations.ts";

export const userConnectionStatus = z.strictObject({
  setup: z.enum(["ready", "required"]),
  connection: z.enum(["connected", "disconnected"]),
  account: z.strictObject({ id: z.string().max(4096), label: z.string().max(4096) }).nullable(),
});

export const userConnectionLaunch = z.strictObject({
  url: z.url(),
  expiresAt: z.iso.datetime(),
});

export const userConnectionAction = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({ action: z.literal("prepare"), completionUrl: z.url() }),
  z.strictObject({ action: z.literal("disconnect") }),
]);

// Only the authenticated control plane supplies this identity to runtime management:
// the member's app identity, as app sign-in issues it.
export const userConnectionInvocation = z.strictObject({
  organizationId: organizationIdentifier,
  appId: z.uuid(),
  hostname: z.string().regex(/^[a-z0-9.-]+$/),
  identity: appCaller,
  operation: userConnectionAction,
});

export const userConnectionEntry = z.strictObject({
  appId: z.uuid(),
  displayName: z.string(),
  /** The connector's sentence about what it is for. */
  description: z.string().nullable().default(null),
  hostname: z.string(),
  /** Selects the app icon, as in the app list. */
  activeDeploymentId: z.uuid(),
  status: userConnectionStatus.nullable(),
  unavailable: z.boolean(),
});

export const userConnectionInput = z.strictObject({ appId: z.uuid() });

export const userConnectionControlPath = "/.well-known/widefleet/user-connections";

/**
 * The entrypoint through which Widefleet manages a person's account in a connector. It chooses
 * where the person returns after connecting, so only Widefleet calls it, never an app.
 */
export const userConnectionEntrypoint = "UserConnection";

/**
 * The path on an app's host that connects the person's account in the connector the app binds
 * under the name that follows, then returns to the page they came from. If connecting did not
 * finish, that page receives the reason in `connectionError`: `access` when the person may not use
 * the connector, and `failed` otherwise.
 */
export const accountConnectionPath = "/.widefleet/connect/";

/**
 * The page of the app at `origin` a person returns to after connecting: a path on that origin,
 * optionally with a query. Returns null for anything that could leave it, such as `//host`.
 * A `connectionError` from an earlier attempt is dropped, so it cannot outlast a new one.
 */
export const connectionReturn = (origin: string, path: string) => {
  // Browsers read a backslash as a slash and drop tabs and newlines from URLs.
  const ambiguous = Array.from({ length: path.length }, (_, index) => path.charCodeAt(index)).some(
    (code) => code === 0x5c || code < 0x20 || code === 0x7f,
  );

  if (!path.startsWith("/") || path.startsWith("//") || ambiguous) return null;
  const base = new URL(origin);
  const destination = new URL(path, base);

  if (destination.origin !== base.origin) return null;
  destination.hash = "";

  if (destination.searchParams.has("connectionError"))
    destination.searchParams.delete("connectionError");

  return destination;
};
