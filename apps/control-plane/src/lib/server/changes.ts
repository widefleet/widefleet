import { changeHub } from "#change-hub";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Transaction } from "./transactions.ts";

const appTopic = (appId: string) => `app:${appId}`;

// A stream checks the session or link and access when it connects. It ends after this long, so a
// page that lost them stops hearing of changes; a page that kept them opens the next stream.
export const changeStreamLifetime = 15 * 60_000;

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

const publish = async (topics: readonly string[]) => {
  if (!topics.length) return;

  try {
    await changeHub.publish(topics);
  } catch (cause) {
    // The write has committed; a page that misses the signal shows it after its next one.
    console.error("Open pages could not be told about a change", cause);
  }
};

/** Tells the apps' open pages to refresh. Call it only after the changes have committed. */
export const publishAppChanges = (appIds: readonly string[]) => publish(appIds.map(appTopic));

/** Yields once subscribed, then whenever the app may have changed, until the signal aborts. */
export const appChanges = (appId: string, signal: AbortSignal) =>
  changeHub.subscribe(appTopic(appId), signal);

const cliLoginTopic = (id: string) => `cli-login:${id}`;

/** Tells the browser that waits on a CLI sign-in that the CLI or the person moved it on. */
export const publishCliLoginChange = (id: string) => publish([cliLoginTopic(id)]);

export const cliLoginChanges = (id: string, signal: AbortSignal) =>
  changeHub.subscribe(cliLoginTopic(id), signal);
