import { command, query, getRequestEvent } from "$app/server";
import { assistantConnectionInput, organizationSelection } from "@platform/contracts";
import { InvalidOperation } from "#server/errors";
import { commandContext, remoteContext } from "#server/remote-support";
import {
  disconnectAssistant,
  readAssistantConnections,
  readCompanyAccount,
  readGetStartedSkipped,
  recordGetStartedSkipped,
} from "#server/settings-account";

export const getCompanyAccount = query(organizationSelection, async (selection) => {
  const { runtime, principal } = await remoteContext(selection);

  const { session } = getRequestEvent().locals;

  return {
    ...(await readCompanyAccount(runtime, principal, session)),
    personalSignIn: Boolean(session && !session.identityOrganizationId && !session.recovery),
  };
});

export const getAssistantConnections = query(organizationSelection, async (selection) => {
  const { runtime, principal } = await remoteContext(selection);

  return readAssistantConnections(runtime, principal);
});

export const disconnectAssistantConnection = command(
  organizationSelection.extend(assistantConnectionInput.shape),
  async ({ id, ...selection }) => {
    const { runtime, principal } = await commandContext(selection);

    try {
      await disconnectAssistant(runtime, principal, id);
    } catch (cause) {
      // Already disconnected, for example from the CLI: the refreshed list shows it is gone.
      if (!(cause instanceof InvalidOperation && cause.code === "NOT_FOUND")) throw cause;
    }

    await getAssistantConnections(selection).refresh();
  },
);

export const getGetStartedSkipped = query(organizationSelection, async (selection) => {
  const { runtime, principal } = await remoteContext(selection);

  return readGetStartedSkipped(runtime, principal);
});

export const skipGetStarted = command(organizationSelection, async (selection) => {
  const { runtime, principal } = await commandContext(selection);
  await recordGetStartedSkipped(runtime, principal);
  await getGetStartedSkipped(selection).refresh();
});
