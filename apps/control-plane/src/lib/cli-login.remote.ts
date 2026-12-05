import { command, getRequestEvent, query } from "$app/server";
import { error } from "@sveltejs/kit";
import { z } from "zod";
import { getRuntime } from "#server/runtime";
import { remoteOperation } from "#server/remote-support";
import { selectCliPlatformByEmail } from "#server/cli-login";
import { changeStreamLifetime, cliLoginChanges } from "#server/changes";

const browserRequest = z.object({ request: z.string().max(128), ticket: z.string().max(128) });

export const inspectCliLogin = query(browserRequest, async ({ request, ticket }) => {
  const runtime = await getRuntime();

  return remoteOperation(() => runtime.cliLogin.inspect(request, ticket));
});

/** Yields a new value whenever the sign-in may have moved on, starting with the connection. */
export const watchCliLogin = query.live(browserRequest, async function* ({ request, ticket }) {
  const runtime = await getRuntime();

  // The link's ticket admits the browser, as it does for the sign-in's state.
  await remoteOperation(() => runtime.cliLogin.inspect(request, ticket));

  const lifetime = AbortSignal.any([
    getRequestEvent().request.signal,
    AbortSignal.timeout(changeStreamLifetime),
  ]);

  for await (const _ of cliLoginChanges(request, lifetime)) yield crypto.randomUUID();
});

// A signed-in visitor continues with the address of their session.
export const chooseCliPlatform = command(browserRequest, async ({ request, ticket }) => {
  const { user } = getRequestEvent().locals;

  if (!user) error(401, "Sign in to continue");
  const runtime = await getRuntime();

  return remoteOperation(() =>
    selectCliPlatformByEmail(runtime.cliLogin, runtime.discoverPlatform, {
      id: request,
      ticket,
      email: user.email,
    }),
  );
});
