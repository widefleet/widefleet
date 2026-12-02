import { z } from "zod";

import { companyProvider, directoryFields } from "@platform/contracts";

export { companyProvider, identityUrl } from "@platform/contracts";

const credentials = z.object({ clientId: z.string().min(1), clientSecret: z.string().min(1) });

export const companyIdentity = z.object({
  provider: companyProvider,
  scopes: z.array(z.string()).optional(),
  management: credentials,
  directory: credentials
    .extend({ fields: directoryFields.default([]) })
    .nullable()
    .default(null),
  allowBrowserWorkers: z.boolean().optional(),
  embeddingOrigins: z.array(z.string()).default([]),
});

export { companyAccountProvider, providerIssuer } from "../company-identity.ts";
