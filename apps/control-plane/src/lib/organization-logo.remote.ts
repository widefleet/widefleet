import { command, requested } from "$app/server";
import { organizationSelection } from "@platform/contracts";
import { z } from "zod";
import { setOrganizationLogo } from "#server/organization-logos";
import { commandContext, queryValue, remoteOperation } from "#server/remote-support";
import { getWorkspace } from "#lib/workspace.remote";
import { maxOrganizationLogoBytes } from "#lib/organization-logo";

// The page scales a chosen image to a small square before sending it; `null` removes the logo.
export const changeOrganizationLogo = command(
  organizationSelection.extend({
    logo: z.file().max(maxOrganizationLogoBytes, "Choose a smaller image.").nullable(),
  }),
  async ({ organizationId, logo }) => {
    const { runtime, principal } = await commandContext({ organizationId });
    const bytes = logo && new Uint8Array(await logo.arrayBuffer());

    queryValue(
      await remoteOperation(() =>
        setOrganizationLogo(runtime.database.db, runtime.storage, principal, bytes),
      ),
    );
    // The page requests its workspace with the optimistic logo.
    await requested(getWorkspace, 1).refreshAll();
  },
);
