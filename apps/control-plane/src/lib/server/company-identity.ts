import { z } from "zod";

import { companyProvider, directoryFields } from "@platform/contracts";

export { companyProvider, identityUrl } from "@platform/contracts";

/** The access a Google Workspace administrator granted the directory client. */
export const googleDirectoryGrant = z.object({
  refreshToken: z.string().min(1),
  /** The administrator's email address. */
  account: z.string().min(1),
  /** The Workspace customer whose groups the directory lists. */
  customerId: z.string().min(1),
  /** The sign-in domain the administrator belongs to. */
  domain: z.string().min(1),
});

const credentials = z.object({ clientId: z.string().min(1), clientSecret: z.string().min(1) });

export const companyIdentity = z.object({
  provider: companyProvider,
  scopes: z.array(z.string()).optional(),
  management: credentials,
  directory: credentials
    .extend({
      fields: directoryFields.default([]),
      // Google Workspace has no application credentials; an administrator grants access instead.
      grant: googleDirectoryGrant.nullable().default(null),
    })
    .nullable()
    .default(null),
  allowBrowserWorkers: z.boolean().optional(),
  embeddingOrigins: z.array(z.string()).default([]),
});

export { companyAccountProvider, providerIssuer } from "../company-identity.ts";
