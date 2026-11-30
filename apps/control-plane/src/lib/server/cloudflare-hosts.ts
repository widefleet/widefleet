import {
  hostCommitResponse,
  hostManagementPath,
  hostReadResponse,
  samePublication,
  type HostPublication,
  type HostRecord,
  type HostRequest,
} from "@platform/app-runtime/hosts";
import * as contract from "@platform/contracts";
import type { CloudflareBindings } from "./cloudflare-config.ts";

// The app runtime owns each hostname's publication record, so the control
// plane reads and commits it through the runtime's management entrypoint.
const request = async (
  runtime: NonNullable<CloudflareBindings["APP_RUNTIME"]>,
  body: HostRequest,
) => {
  const response = await runtime.fetch(`https://runtime.internal${hostManagementPath}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The app's publication could not be read (HTTP ${response.status})`);
  }

  return response.json();
};

const runtimeBinding = (bindings: Pick<CloudflareBindings, "APP_RUNTIME">) => {
  if (!bindings.APP_RUNTIME) throw new Error("The app runtime service binding is missing");

  return bindings.APP_RUNTIME;
};

/** What a hostname serves, or null when it was never published. */
export const readHost = async (
  bindings: Pick<CloudflareBindings, "APP_RUNTIME">,
  hostname: string,
) =>
  hostReadResponse.parse(await request(runtimeBinding(bindings), { action: "read", hostname }))
    .record;

/**
 * Commits a publication if the hostname is still at the expected generation.
 * When the outcome is unknown, the record is read again; only the exact
 * publication counts as committed. Returns the record the hostname serves
 * and whether it is this publication.
 */
export const commitHost = async (
  bindings: Pick<CloudflareBindings, "APP_RUNTIME">,
  hostname: string,
  expected: number,
  publication: HostPublication,
): Promise<{ committed: boolean; record: HostRecord | null }> => {
  const runtime = runtimeBinding(bindings);

  try {
    return hostCommitResponse.parse(
      await request(runtime, { action: "commit", hostname, expected, publication }),
    );
  } catch (cause) {
    const record = await readHost(bindings, hostname);

    if (record && samePublication(record, publication)) return { committed: true, record };

    throw cause;
  }
};

/** The immutable version a host record serves. */
export const readServingVersion = async (
  bindings: Pick<CloudflareBindings, "ARTIFACTS">,
  record: Extract<HostRecord, { state: "serving" }>,
) => {
  const object = await bindings.ARTIFACTS.get(`versions/${record.appId}/${record.version}.json`);

  if (!object) throw new Error("The published version is missing");
  const app = contract.publishedApp.parse(await object.json());

  if (app.appId !== record.appId || app.version !== record.version)
    throw new Error("The published version does not match its host record");

  return app;
};
