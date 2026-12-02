import { organizationIdentifier } from "@platform/contracts";
import { z } from "zod";
import { signMcpStatement, verifyMcpStatement } from "./mcp-cli-login.ts";

// Long enough for one directory request, which the runtime signs right before it.
const lifetime = 60_000;

/**
 * Says that a published app of this organization asks the company directory. The runtime
 * signs it for the app's `WIDEFLEET_DIRECTORY` binding; the control plane asks the edge to
 * verify it.
 */
export const appDirectory = z.strictObject({
  purpose: z.literal("widefleet-app-directory/v1"),
  organizationId: organizationIdentifier,
  appId: z.uuid(),
  expiresAt: z.number().int(),
});

export const signAppDirectory = (
  secret: string,
  app: Pick<z.infer<typeof appDirectory>, "organizationId" | "appId">,
) =>
  signMcpStatement(
    secret,
    appDirectory.parse({
      purpose: "widefleet-app-directory/v1",
      ...app,
      expiresAt: Date.now() + lifetime,
    }),
  );

export const verifyAppDirectory = (secret: string, value: string) =>
  verifyMcpStatement(secret, value, appDirectory);
