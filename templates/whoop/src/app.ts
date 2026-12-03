import { WorkerEntrypoint } from "cloudflare:workers";
import { WhoopApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, approvalPageRequest } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's WHOOP data through WHOOP's API. Each offered
 * operation is a method. Reading never asks; revoking the app's access asks
 * the user first according to their approval level.
 *
 * @remarks
 * Inputs and results keep WHOOP's field names. Lists take `start`, `end` and
 * `limit` and answer with `records` and a `next_token` while more remain: pass
 * it as `nextToken` for the next page. Scores are present when `score_state` is
 * `SCORED`.
 *
 * A result with a `connectUrl`, such as `connection_required`, means the user
 * still has to connect, reconnect or set up their account. Show `connectUrl` as
 * a link: they connect there and come back to your app.
 *
 * @example
 * ```ts
 * const cycles = await env.WHOOP.listCycles({ start: "2026-11-01T00:00:00.000Z", limit: 10 });
 * if (cycles.status === "connected") {
 *   for (const cycle of cycles.data.records ?? []) {
 *     console.log(cycle.start, cycle.score?.strain);
 *   }
 * } else if ("connectUrl" in cycles) {
 *   // Show cycles.connectUrl as a link to connect the account.
 * }
 * ```
 */
export default class Whoop extends WhoopApi {
  /** Check account setup and linking. Connect the WHOOP account on this app's page. */
  async connectionStatus() {
    return accountConnection(this.env, this.ctx.props).status();
  }

  /** The current user's approval level, which decides when changes ask first. */
  async approvalLevel() {
    return readApprovalLevel(this.env, this.ctx.props);
  }

  /**
   * Set when the current user is asked before changes run. Asking more takes
   * effect at once; asking less asks the user to confirm.
   */
  async setApprovalLevel(input: { level: ApprovalLevel }) {
    return changeApprovalLevel("WHOOP", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await approvalPageRequest(this.env, this.ctx.props, request)) ??
      accountConnection(this.env, this.ctx.props).fetch(request)
    );
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return accountConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return accountConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return accountConnection(this.env, this.ctx.props).disconnect();
  }
}
