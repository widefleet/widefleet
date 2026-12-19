import type { PasskeyOptions } from "@better-auth/passkey";
import { APIError } from "better-auth/api";
import { createHash } from "node:crypto";
import { z } from "zod";

const invalidLink = () =>
  new APIError("UNAUTHORIZED", { message: "This setup link is invalid, expired or already used." });

const identifier = (headers?: Headers) => {
  const token = headers?.get("x-widefleet-setup");

  if (!token || !/^[A-Za-z0-9_-]{43,128}$/.test(token)) throw invalidLink();

  return "owner-passkey:" + createHash("sha256").update(token).digest("hex");
};

export const ownerPasskeyRegistration: PasskeyOptions["registration"] = {
  requireSession: false,
  async resolveUser({ ctx }) {
    const adapter = ctx.context.internalAdapter;
    const link = await adapter.findVerificationValue(identifier(ctx.headers));

    if (!link || link.expiresAt <= new Date()) throw invalidLink();
    const owner = await adapter.findUserById(link.value);

    if (!owner) throw invalidLink();

    return { id: owner.id, name: owner.email, displayName: owner.name };
  },
  async afterVerification({ ctx, user }) {
    if (ctx.context.session) return;

    // Better Auth wraps passkey and session creation in a transaction when createSession is set.
    if (!z.object({ createSession: z.literal(true) }).safeParse(ctx.body).success)
      throw invalidLink();

    const link = await ctx.context.internalAdapter.consumeVerificationValue(
      identifier(ctx.headers),
    );

    if (link?.value !== user.id) throw invalidLink();
  },
};
