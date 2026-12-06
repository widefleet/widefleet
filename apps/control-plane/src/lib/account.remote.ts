import { command, query, getRequestEvent } from "$app/server";
import { error } from "@sveltejs/kit";
import { assistantConnectionInput, organizationSelection } from "@platform/contracts";
import { InvalidOperation } from "#server/errors";
import { commandContext, remoteContext } from "#server/remote-support";
import {
  disconnectAssistant,
  readAssistantConnections,
  readCompanyAccount,
} from "#server/settings-account";

export const getCompanyAccount = query(organizationSelection, async (selection) => {
  const { runtime, principal } = await remoteContext(selection);

  return readCompanyAccount(runtime, principal, getRequestEvent().locals.session);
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
      if (cause instanceof InvalidOperation) error(404, cause.message);
      throw cause;
    }

    await getAssistantConnections(selection).refresh();
  },
);
