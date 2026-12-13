import { hostManagementPath, hostReadResponse } from "@platform/app-runtime/hosts";
import type { apps } from "../src/lib/server/schema.ts";

type Host = Pick<
  typeof apps.$inferSelect,
  "hostname" | "id" | "state" | "removedAt" | "activeDeploymentId"
>;

// Removal erases operation history. Include removed apps and previews, but transfer
// a reused hostname only once, checking it against its current owner.
export const transferHosts = async (
  runtime: {
    fetch(
      url: string,
      init: { method: string; headers: Record<string, string>; body: string },
    ): Promise<Pick<Response, "ok" | "status" | "text">>;
  },
  apps: Host[],
) => {
  const hosts = new Map<string, Host>();

  for (const app of apps)
    if (!app.removedAt || !hosts.has(app.hostname)) hosts.set(app.hostname, app);

  let serving = 0;
  let removed = 0;

  for (const [hostname, app] of hosts) {
    const response = await runtime.fetch(`https://runtime.internal${hostManagementPath}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "transfer", hostname }),
    });

    const body = await response.text();

    if (!response.ok)
      throw new Error(`Host transfer failed for app ${app.id} (HTTP ${response.status})`);

    const { record } = hostReadResponse.parse(JSON.parse(body));

    if (record?.state === "serving") {
      if (app.removedAt || record.appId !== app.id)
        throw new Error(`Unexpected publication owner for app ${app.id}`);

      serving++;
    } else {
      // Unpublish writes the removal before cleanup clears the active deployment.
      const unpublished = app.state === "deleting" && record?.appId === app.id;

      if (app.activeDeploymentId && !app.removedAt && !unpublished)
        throw new Error(`Missing publication for app ${app.id}`);

      if (record) removed++;
    }
  }

  return { total: hosts.size, serving, removed };
};
