import { changeHub } from "#change-hub";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Transaction } from "./transactions.ts";

const appTopic = (appId: string) => `app:${appId}`;

const changedApp = z.object({ id: z.uuid() });

/**
 * The apps the transaction's writes changed so far, with the parents of changed previews, which
 * list them. Database triggers record them (migration 0050), whichever code writes.
 */
export const recordedAppChanges = async (transaction: Transaction) => {
  const result = await transaction.execute(sql`
    with changed as (
      select distinct unnest(
        string_to_array(nullif(current_setting('widefleet.changed_apps', true), ''), ',')
      )::uuid as id
    )
    select id from changed
    union
    select parent_id as id from app where id in (select id from changed) and parent_id is not null
  `);

  return z
    .array(changedApp)
    .parse(result.rows)
    .map(({ id }) => id);
};

/** Tells the apps' open pages to refresh. Call it only after the changes have committed. */
export const publishAppChanges = async (appIds: readonly string[]) => {
  if (!appIds.length) return;

  try {
    await changeHub.publish(appIds.map(appTopic));
  } catch (cause) {
    // The write has committed; a page that misses the signal shows it after its next one.
    console.error("Open pages could not be told about an app change", cause);
  }
};

/** Yields once subscribed, then whenever the app may have changed, until the signal aborts. */
export const appChanges = (appId: string, signal: AbortSignal) =>
  changeHub.subscribe(appTopic(appId), signal);
