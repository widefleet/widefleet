import { z } from "zod";

/** An AI assistant a person connected over MCP, named as the assistant registered itself. */
export const assistantConnection = z.strictObject({
  id: z.string().min(1),
  client: z.string().nullable(),
  connectedAt: z.iso.datetime(),
});

export const assistantConnectionInput = z.strictObject({ id: z.string().min(1) });
