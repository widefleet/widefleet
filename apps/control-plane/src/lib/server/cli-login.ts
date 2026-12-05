import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { and, eq, gt, like, lt } from "drizzle-orm";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { z } from "zod";
import { verification } from "./auth-schema.ts";
import type { Configuration } from "./config.ts";
import type { DatabaseExecutor } from "./database.ts";
import { discoveredPlatformUrl } from "./platform-discovery.ts";
import { cloudPlatformUrl } from "../cli-command.ts";
import { publishCliLoginChange } from "./changes.ts";

const prefix = "cli-routing:";

const secret = () => randomBytes(32).toString("base64url");

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/);

const userCode = z.string().min(1).max(128);

const credentials = z.object({ request_id: token, cli_token: token });

const stored = z.object({
  browserHash: z.string(),
  cliHash: z.string(),
  platformUrl: discoveredPlatformUrl.nullable(),
  userCode: userCode.nullable(),
});

export const createCliLogin = (database: DatabaseExecutor, configuration: Configuration) => {
  const enabled = () => {
    if (configuration.PLATFORM_URL !== cloudPlatformUrl) throw new APIError("NOT_FOUND");
  };

  const read = async (id: string, credential: string, channel: "browserHash" | "cliHash") => {
    enabled();

    const [row] = await database
      .select()
      .from(verification)
      .where(eq(verification.id, prefix + token.parse(id)));

    if (!row || row.expiresAt <= new Date())
      throw new APIError("GONE", {
        message: "This sign-in link expired. Start the sign-in again.",
      });
    const value = stored.parse(JSON.parse(row.value));

    if (!timingSafeEqual(Buffer.from(hash(token.parse(credential))), Buffer.from(value[channel])))
      throw new APIError("UNAUTHORIZED", {
        message: "This sign-in link is invalid. Start the sign-in again.",
      });

    return { row, value };
  };

  const save = async (login: Awaited<ReturnType<typeof read>>, value: z.infer<typeof stored>) => {
    const changed = await database
      .update(verification)
      .set({ value: JSON.stringify(value) })
      .where(
        and(
          eq(verification.id, login.row.id),
          eq(verification.value, login.row.value),
          gt(verification.expiresAt, new Date()),
        ),
      )
      .returning({ id: verification.id });

    if (!changed.length)
      throw new APIError("CONFLICT", { message: "This sign-in changed. Reload the page." });
  };

  const inspect = (value: z.infer<typeof stored>) => {
    let url: URL | null = null;

    if (value.platformUrl && value.userCode) {
      url = new URL("/device", value.platformUrl);
      url.searchParams.set("user_code", value.userCode);
    }

    return { platformUrl: value.platformUrl, verificationUri: url?.href ?? null };
  };

  return {
    async start() {
      enabled();
      const id = secret();
      const browserToken = secret();
      const cliToken = secret();
      // Routing only: device grants and tokens are issued directly by Better Auth
      // at the selected installation. This record holds only the public user code.
      await database
        .delete(verification)
        .where(and(like(verification.id, `${prefix}%`), lt(verification.expiresAt, new Date())));
      await database.insert(verification).values({
        id: prefix + id,
        identifier: prefix + id,
        value: JSON.stringify({
          browserHash: hash(browserToken),
          cliHash: hash(cliToken),
          platformUrl: null,
          userCode: null,
        }),
        expiresAt: new Date(Date.now() + 30 * 60_000),
      });
      const url = new URL("/cli-login", cloudPlatformUrl);
      url.searchParams.set("request", id);
      url.searchParams.set("ticket", browserToken);

      return {
        request_id: id,
        cli_token: cliToken,
        verification_uri: url.href,
        expires_in: 1800,
        interval: 2,
      };
    },
    async inspect(id: string, ticket: string) {
      return inspect((await read(id, ticket, "browserHash")).value);
    },
    async select(id: string, ticket: string, origin: string) {
      const login = await read(id, ticket, "browserHash");
      const platformUrl = discoveredPlatformUrl.parse(origin);

      if (login.value.platformUrl) {
        if (login.value.platformUrl !== platformUrl)
          throw new APIError("CONFLICT", { message: "This login already has a destination" });

        return inspect(login.value);
      }

      const value = { ...login.value, platformUrl };
      await save(login, value);
      await publishCliLoginChange(id);

      return inspect(value);
    },
    async poll(id: string, cliToken: string) {
      return { platform_url: (await read(id, cliToken, "cliHash")).value.platformUrl };
    },
    async ready(id: string, cliToken: string, code: string) {
      const login = await read(id, cliToken, "cliHash");

      if (!login.value.platformUrl)
        throw new APIError("CONFLICT", { message: "Select an installation first" });
      const parsed = userCode.parse(code);

      if (login.value.userCode && login.value.userCode !== parsed)
        throw new APIError("CONFLICT", { message: "This login already has a device code" });

      if (!login.value.userCode) {
        await save(login, { ...login.value, userCode: parsed });
        // The browser waits for this code to continue at the installation.
        await publishCliLoginChange(id);
      }

      return { success: true };
    },
  };
};

export const cliLoginPlugin = (login: ReturnType<typeof createCliLogin>) => ({
  id: "cli-login",
  rateLimit: [
    { pathMatcher: (path: string) => path === "/cli-login/start", window: 60, max: 3 },
    { pathMatcher: (path: string) => path === "/cli-login/poll", window: 60, max: 60 },
  ],
  endpoints: {
    startCliLogin: createAuthEndpoint(
      "/cli-login/start",
      // No input is consumed. workerd can expose an empty body stream for the
      // CLI's bodyless POST, which must not trigger JSON Content-Type validation.
      { method: "POST", disableBody: true },
      async (context) => {
        context.setHeader("cache-control", "no-store");

        return context.json(await login.start());
      },
    ),
    pollCliLogin: createAuthEndpoint(
      "/cli-login/poll",
      { method: "POST", body: credentials },
      async (context) => {
        context.setHeader("cache-control", "no-store");

        return context.json(await login.poll(context.body.request_id, context.body.cli_token));
      },
    ),
    readyCliLogin: createAuthEndpoint(
      "/cli-login/ready",
      { method: "POST", body: credentials.extend({ user_code: userCode }) },
      async (context) => {
        context.setHeader("cache-control", "no-store");

        return context.json(
          await login.ready(
            context.body.request_id,
            context.body.cli_token,
            context.body.user_code,
          ),
        );
      },
    ),
  },
});

// The browser names the person's address once, on the normal sign-in or through its session.
// Its domain selects the installation unless this login already has one.
export const selectCliPlatformByEmail = async (
  cliLogin: ReturnType<typeof createCliLogin>,
  discover: (domain: string) => Promise<string>,
  request: { id: string; ticket: string; email: string },
) => {
  const login = await cliLogin.inspect(request.id, request.ticket);

  const origin =
    login.platformUrl ??
    (await discover(request.email.slice(request.email.lastIndexOf("@") + 1)).catch(() => {
      throw new APIError("SERVICE_UNAVAILABLE", {
        message: "Could not find where your company signs in. Try again in a moment.",
      });
    }));

  return cliLogin.select(request.id, request.ticket, origin);
};
