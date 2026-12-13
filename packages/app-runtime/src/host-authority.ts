import { DurableObject } from "cloudflare:workers";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { storedHost, storeHost } from "./host-import.ts";
import {
  hostPublication,
  hostRecord,
  samePublication,
  type HostPublication,
} from "./host-protocol.ts";
import type { ParentEnvironment } from "./types.ts";

// Keep the existing RPCs alive until the control plane also writes R2 directly.
// For each hostname the transfer and old callers' commits share one input gate.
// Retain the former record for inspection, but never replay it after the handoff.
export class HostAuthority extends DurableObject<ParentEnvironment> {
  #pending(hostname: string) {
    const namespace = this.env.WIDEFLEET_HOSTS;

    if (
      !namespace ||
      !inJurisdiction(namespace, this.env.WIDEFLEET_JURISDICTION)
        .idFromName(hostname)
        .equals(this.ctx.id)
    )
      throw new Error("The hostname does not belong to this host authority");

    if (this.ctx.storage.kv.get("transferred")) return null;
    const record = this.ctx.storage.kv.get("record");

    return record === undefined ? null : hostRecord.parse(record);
  }

  async lookup(hostname: string) {
    return (
      this.#pending(hostname) ?? (await storedHost(this.env.WIDEFLEET_PACKAGES, hostname)).record
    );
  }

  async #transfer(hostname: string) {
    const record = this.#pending(hostname);
    const bucket = this.env.WIDEFLEET_PACKAGES;

    if (!record) return storedHost(bucket, hostname);
    const previous = await bucket.head(`hosts/${hostname}.json`);
    const result = await storeHost(bucket, hostname, record, previous?.etag ?? null);
    this.ctx.storage.kv.put("transferred", true);

    return result;
  }

  async transfer(hostname: string) {
    return this.ctx.blockConcurrencyWhile(async () => (await this.#transfer(hostname)).record);
  }

  async commit(hostname: string, expected: number, input: HostPublication) {
    const publication = hostPublication.parse(input);

    return this.ctx.blockConcurrencyWhile(async () => {
      const { record: current, etag } = await this.#transfer(hostname);

      if (current && samePublication(current, publication))
        return { committed: true as const, record: current };

      if (
        (current?.generation ?? 0) !== expected ||
        (current?.appId === publication.appId &&
          publication.deploymentSequence < current.deploymentSequence)
      )
        return { committed: false as const, record: current };

      const record = hostRecord.parse({ ...publication, generation: expected + 1 });
      await storeHost(this.env.WIDEFLEET_PACKAGES, hostname, record, etag);

      return { committed: true as const, record };
    });
  }
}
