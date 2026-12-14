import { WorkerEntrypoint } from "cloudflare:workers";

export class Events extends WorkerEntrypoint {
  ready() {
    // Resolving this entrypoint evaluates the app module without invoking a handler.
    return true;
  }
}
