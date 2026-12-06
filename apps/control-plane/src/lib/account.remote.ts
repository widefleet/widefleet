import { command, query, getRequestEvent } from "$app/server";
import { organizationSelection } from "@platform/contracts";
import { z } from "zod";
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
  organizationSelection.extend({ id: z.string().min(1) }),
  async ({ id, ...selection }) => {
    const { runtime, principal } = await commandContext(selection);

    await disconnectAssistant(runtime, principal, id);
    await getAssistantConnections(selection).refresh();
  },
);
