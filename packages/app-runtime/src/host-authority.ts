import { DurableObject } from "cloudflare:workers";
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
  lookup(): HostRecord | null {
    const stored = this.ctx.storage.kv.get(recordKey);

    return stored === undefined ? null : hostRecord.parse(stored);
  }

  // Applies only if the caller read the current generation, unless the exact
  // publication is already committed, so a retry after a lost acknowledgement
  // succeeds without another generation.
  commit(expected: number, input: HostPublication) {
    const publication = hostPublication.parse(input);
    const current = this.lookup();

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
