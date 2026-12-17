import { WorkerEntrypoint } from "cloudflare:workers";
import { SplitwiseApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, saveApprovalLevel } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use the current user's Splitwise account through Splitwise's API. Each
 * offered operation is a method. Reading never asks; changes ask the user
 * first according to their approval level.
 *
 * @remarks
 * Inputs and results keep Splitwise's field names. Amounts are decimal strings
 * with two places, such as `"25.00"`. Expenses that list who paid and owes what
 * name each person in flattened fields, `users__{index}__{property}`. Splitwise
 * answers some failed changes with HTTP 200; they return `splitwise_error`
 * with status 200.
 *
 * @example
 * ```ts
 * const created = await env.SPLITWISE.createExpense({
 *   body: { group_id: 1234, split_equally: true, cost: "25.00", description: "Groceries" },
 * });
 * if (created.status === "connected") console.log(created.data.expenses?.[0]?.id);
 * ```
 */
export default class Splitwise extends SplitwiseApi {
  /** Check account setup and linking. Connect the Splitwise account on this app's page. */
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
    return changeApprovalLevel("Splitwise", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await saveApprovalLevel(this.env, this.ctx.props, request)) ??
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
