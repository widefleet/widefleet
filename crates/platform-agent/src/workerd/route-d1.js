import { WorkerEntrypoint } from "cloudflare:workers";
import Database from "./d1.js";

export { D1Database } from "./d1.js";

// The bundled D1 service handles both the SQL HTTP endpoint and session RPC.
export class SelectedDatabase extends Database {}

export default class extends WorkerEntrypoint {
  /** @param {string | null} database */
  #select(database) {
    if (!database || !/^r[0-9a-f]{40}$/.test(database)) throw new Error("Invalid database");

    const context = /** @type {import("./services").DatabaseContext} */ (this.ctx);

    return context.exports.SelectedDatabase({ props: { database } });
  }

  /** @param {Request} request */
  fetch(request) {
    return this.#select(request.headers.get("x-database")).fetch(request);
  }

  /**
   * @param {string} database
   * @param {import("./services").Query} query
   */
  routedQuery(database, query) {
    return this.#select(database).query(query);
  }
}
