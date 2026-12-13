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

  // The previous control plane can still delete hosts/ during removal cleanup.
  // Never treat that gap as generation zero or replay a serving version into it.
  #removed() {
    const record = this.ctx.storage.kv.get("removal");

    return record === undefined ? null : hostRecord.parse(record);
  }

  async lookup(hostname: string) {
    return (
      this.#pending(hostname) ??
      (await storedHost(this.env.WIDEFLEET_PACKAGES, hostname)).record ??
      this.#removed()
    );
  }

  async #transfer(hostname: string) {
    const record = this.#pending(hostname);
    const bucket = this.env.WIDEFLEET_PACKAGES;

    if (!record) {
      const current = await storedHost(bucket, hostname);
      const removal = current.record ? null : this.#removed();

      return removal ? storeHost(bucket, hostname, removal, null) : current;
    }

    const previous = await bucket.head(`hosts/${hostname}.json`);

    // A prior attempt may have completed the PUT but lost its acknowledgement.
    // Never replace a different publication by a writer already using R2.
    if (previous?.customMetadata?.["widefleet_host_generation"] !== undefined) {
      const current = await storedHost(bucket, hostname);

      if (
        current.record?.generation !== record.generation ||
        !samePublication(current.record, record)
      )
        throw new Error("The R2 publication changed before the transfer");
    }

    const result = await storeHost(bucket, hostname, record, previous?.etag ?? null);

    if (record.state === "removed") this.ctx.storage.kv.put("removal", record);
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

      if (current && samePublication(current, publication)) {
        if (current.state === "removed") this.ctx.storage.kv.put("removal", current);

        return { committed: true as const, record: current };
      }

      if (
        (current?.generation ?? 0) !== expected ||
        (current?.appId === publication.appId &&
          publication.deploymentSequence < current.deploymentSequence)
      )
        return { committed: false as const, record: current };

      const record = hostRecord.parse({ ...publication, generation: expected + 1 });
      await storeHost(this.env.WIDEFLEET_PACKAGES, hostname, record, etag);

      if (record.state === "removed") this.ctx.storage.kv.put("removal", record);

      return { committed: true as const, record };
    });
  }
}
