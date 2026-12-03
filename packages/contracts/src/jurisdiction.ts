import { z } from "zod";

// A Cloudflare installation can keep its data in one jurisdiction. Cloudflare sets a
// resource's jurisdiction when it creates the resource and never changes it afterwards.
export const jurisdiction = z.enum(["eu", "us", "fedramp"]);

/** The namespace's objects in the installation's jurisdiction, if it has one. */
export const inJurisdiction = <
  Namespace extends { jurisdiction(name: z.infer<typeof jurisdiction>): Namespace },
>(
  namespace: Namespace,
  configured: string | undefined,
) => {
  const name = jurisdiction.optional().parse(configured || undefined);

  return name ? namespace.jurisdiction(name) : namespace;
};
