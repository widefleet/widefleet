import { DurableObject } from "cloudflare:workers";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { importLegacyHost } from "./host-import.ts";
import {
  hostPublication,
  hostRecord,
  samePublication,
  type HostPublication,
  type HostRecord,
} from "./host-protocol.ts";
import type { ParentEnvironment } from "./types.ts";

const recordKey = "record";

/**
 * Decides which publication serves one hostname. Each hostname has its own
 * object, so a lookup reads one strongly consistent record next to where the
 * app is used instead of the artifact bucket. The record is never deleted: a
 * removal keeps its owner and generation, so a delayed first publication of a
 * removed app still fails its expected generation.
 */
export class HostAuthority extends DurableObject<ParentEnvironment> {
  #record() {
    const stored = this.ctx.storage.kv.get(recordKey);

    return stored === undefined ? null : hostRecord.parse(stored);
  }

  // Until the object holds a record, each request first imports the hostname's
  // earlier record, before any lookup or commit can interleave. Afterwards the
  // object never reads it again.
  async #imported(hostname: string) {
    if (this.ctx.storage.kv.get(recordKey) !== undefined) return;
    const namespace = this.env.WIDEFLEET_HOSTS;

    if (
      !namespace ||
      !inJurisdiction(namespace, this.env.WIDEFLEET_JURISDICTION)
        .idFromName(hostname)
        .equals(this.ctx.id)
    )
      throw new Error("The hostname does not belong to this host authority");

    await this.ctx.blockConcurrencyWhile(async () => {
      if (this.ctx.storage.kv.get(recordKey) !== undefined) return;
      const record = await importLegacyHost(this.env.WIDEFLEET_PACKAGES, hostname);

      if (record) this.ctx.storage.kv.put(recordKey, record);
    });
  }

  async lookup(hostname: string): Promise<HostRecord | null> {
    await this.#imported(hostname);

    return this.#record();
  }

  // Applies only if the caller read the current generation, unless the exact
  // publication is already committed, so a retry after a lost acknowledgement
  // succeeds without another generation.
  async commit(hostname: string, expected: number, input: HostPublication) {
    const publication = hostPublication.parse(input);

    await this.#imported(hostname);
    const current = this.#record();

    if (current && samePublication(current, publication))
      return { committed: true as const, record: current };

    if ((current?.generation ?? 0) !== expected)
      return { committed: false as const, record: current };

    // An older deployment of the same app may retry, but must never replace newer code.
    if (
      current?.appId === publication.appId &&
      publication.deploymentSequence < current.deploymentSequence
    )
      return { committed: false as const, record: current };

    const record = hostRecord.parse({ ...publication, generation: (current?.generation ?? 0) + 1 });

    this.ctx.storage.kv.put(recordKey, record);

    return { committed: true as const, record };
  }
}
