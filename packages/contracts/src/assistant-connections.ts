import { z } from "zod";

// The OAuth provider's grant identifier.
const connectionId = z.string().regex(/^[A-Za-z0-9_-]{16}$/);

/** An AI assistant a person connected over MCP, named as the assistant registered itself. */
export const assistantConnection = z.strictObject({
  id: connectionId,
  client: z.string().nullable(),
  connectedAt: z.iso.datetime(),
});

export const assistantConnectionInput = z.strictObject({ id: connectionId });
