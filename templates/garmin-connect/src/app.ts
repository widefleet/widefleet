import { WorkerEntrypoint } from "cloudflare:workers";
import { GarminConnectApi } from "./api.ts";
import { keyConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Read the current user's own Garmin Connect data through Garmin's Personal
 * API: activities and their files, daily summaries, sleep, heart rate, HRV,
 * Body Battery, fitness, weight, nutrition and women's health. Each offered
 * operation is a method; every method only reads.
 *
 * @remarks
 * Dates are calendar dates in the `YYYY-MM-DD` format, and date ranges have the
 * limits Garmin's descriptions state, such as 31 days for `listDailySleep`.
 * `listActivityTypes` returns the keys `searchActivities` filters by.
 *
 * `downloadActivity` returns an activity's original file, such as its FIT file,
 * as a ZIP archive in `base64`. `connectionStatus` tells whether the user saved
 * a key Garmin accepts.
 *
 * A result with a `connectUrl`, such as `connection_required`, means the user
 * still has to connect, reconnect or set up their account. Show `connectUrl` as
 * a link: they connect there and come back to your app.
 *
 * @example
 * ```ts
 * const runs = await env.GARMIN.searchActivities({
 *   activityType: "running",
 *   startDate: "2026-11-01",
 *   endDate: "2026-11-30",
 * });
 * if (runs.status === "connected") {
 *   for (const activity of runs.data) {
 *     console.log(activity.activityName, activity.distance);
 *   }
 * } else if ("connectUrl" in runs) {
 *   // Show runs.connectUrl as a link to connect the account.
 * }
 * ```
 */
export default class GarminConnect extends GarminConnectApi {
  /** Check whether the user saved a Personal API key Garmin accepts. Save it on this app's page. */
  async connectionStatus() {
    return keyConnection(this.env, this.ctx.props).status();
  }

  override async fetch(request: Request) {
    return keyConnection(this.env, this.ctx.props).fetch(request);
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return keyConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return keyConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return keyConnection(this.env, this.ctx.props).disconnect();
  }
}
