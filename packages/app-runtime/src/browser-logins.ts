import { DurableObject } from "cloudflare:workers";
import {
  browserLogin,
  browserLoginLifetime,
  verifyBrowserLogin,
  type BrowserLogin,
} from "@platform/auth-proxy/browser-login";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";

const pending = z.strictObject({ login: browserLogin, expiresAt: z.number().int() });

/**
 * One pending browser login, named by the random ID its link's code carries. The link works once:
 * redeeming reads and deletes the login within one event, so a second request finds nothing.
 */
export class BrowserLogins extends DurableObject<ParentEnvironment> {
  async record(login: BrowserLogin) {
    const expiresAt = Date.now() + browserLoginLifetime;

    await this.ctx.storage.put("pending", pending.parse({ login, expiresAt }));
    await this.ctx.storage.setAlarm(expiresAt);
  }

  async redeem() {
    const stored = await this.ctx.storage.get("pending");

    if (stored === undefined) return null;
    await this.ctx.storage.deleteAll();
    const parsed = pending.safeParse(stored);

    return parsed.success && parsed.data.expiresAt > Date.now() ? parsed.data.login : null;
  }

  // An unused login leaves nothing behind.
  override async alarm() {
    await this.ctx.storage.deleteAll();
  }
}

const logins = (environment: ParentEnvironment, id: string) =>
  inJurisdiction(
    environment.WIDEFLEET_BROWSER_LOGINS,
    environment.WIDEFLEET_JURISDICTION,
  ).getByName(id);

export const recordBrowserLogin = (
  environment: ParentEnvironment,
  id: string,
  login: BrowserLogin,
) => logins(environment, id).record(login);

// Only codes the MCP server signed and that have not expired reach a login's object.
export const redeemBrowserLogin = async (environment: ParentEnvironment, code: string) => {
  const issued = await verifyBrowserLogin(environment.WIDEFLEET_CONTROL_TOKEN, code);

  if (!issued) return null;
  const login = await logins(environment, issued.id).redeem();

  return login?.organizationId === issued.organizationId ? login : null;
};
