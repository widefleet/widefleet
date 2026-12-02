import { error, redirect } from "@sveltejs/kit";
import { InvalidOperation } from "#server/errors";
import { remoteContext } from "#server/remote-support";
import { getRuntime } from "#server/runtime";
import { workspacePath } from "#lib/workspace-path";
import type { RequestHandler } from "./$types";

// Google returns the administrator who connected the directory here, with the state they left
// with. Every outcome leads back to the company sign-in settings, which show it.
export const GET: RequestHandler = async ({ url }) => {
  const runtime = await getRuntime();
  const state = url.searchParams.get("state") ?? "";
  const organizationId = runtime.directoryConnection.organizationOf(state);

  if (!organizationId) error(400, "This directory connection link is not valid.");

  const { principal, organization } = await remoteContext({ organizationId });
  const code = url.searchParams.get("code");

  const outcome = async () => {
    if (!code)
      return url.searchParams.get("error") === "access_denied"
        ? "Google Workspace access was not allowed. Connect the directory again to allow it."
        : "Google did not complete the connection. Connect the directory again.";

    try {
      await runtime.directoryConnection.complete(principal, { state, code });

      return null;
    } catch (cause) {
      if (cause instanceof InvalidOperation) return cause.message;
      throw cause;
    }
  };

  const failure = await outcome();

  redirect(
    303,
    `${workspacePath(organization.slug, "/settings/company-sign-in")}?${new URLSearchParams(
      failure ? { directoryError: failure } : { directory: "connected" },
    )}`,
  );
};
