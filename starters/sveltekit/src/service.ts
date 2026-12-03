import { WorkerEntrypoint } from "cloudflare:workers";
import { listNotes } from "./lib/server/data.ts";

/** Team notes shared by everyone who can open the app. */
export class Notes extends WorkerEntrypoint<Cloudflare.Env, WidefleetProps> {
  /**
   * Lists the 100 newest notes.
   * @returns The notes, newest first.
   */
  async list() {
    const notes = await listNotes();

    if (notes.isErr()) throw new Error(notes.error.message);

    return notes.value;
  }
}
