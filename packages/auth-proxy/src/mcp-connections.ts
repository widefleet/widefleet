import { z } from "zod";

/** An MCP client a person connected, named as the client registered itself. */
export const mcpConnection = z.strictObject({
  id: z.string(),
  client: z.string().nullable(),
  connectedAt: z.number(),
});
