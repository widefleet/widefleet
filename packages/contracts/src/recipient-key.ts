import { z } from "zod";

/** The public key that senders seal to. Its `kid` names the version and purpose that open. */
export const recipientKey = z.strictObject({
  kty: z.literal("OKP"),
  crv: z.literal("X25519"),
  kid: z.string().min(1),
  x: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
});

export type RecipientKey = z.infer<typeof recipientKey>;
