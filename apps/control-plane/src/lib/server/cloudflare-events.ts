import * as contract from "@platform/contracts";
import { z } from "zod";
import type { R2Bucket } from "@cloudflare/workers-types";
import type { Database } from "./database.ts";
import type { createCloudflareProvisioner } from "./cloudflare-provisioning.ts";
import {
  updateCloudflareSubscription,
  cloudflareSubscriptionRejected,
} from "./cloudflare-subscription-updates.ts";
import { InvalidOperation } from "./errors.ts";

const events = z.object({
  crons: z.array(z.string()),
});

const registration = z.object({
  hostname: z.string(),
  deleted: z.boolean().default(false),
  sequence: z.number(),
  published: events.nullable(),
  pending: z.record(
    z.string(),
    z.object({ sequence: z.number(), events, activating: z.boolean() }),
  ),
});

const registry = z.object({
  apps: z.record(z.string(), registration),
  configuration: contract.appEventConfiguration,
});

const key = "events/configuration.json";

const configuration = (apps: z.infer<typeof registry>["apps"]) => {
  const crons: Record<string, string[]> = {};

  for (const app of Object.values(apps)) {
    if (app.deleted) continue;

    const versions = [
      ...Object.values(app.pending).map((entry) => entry.events),
      ...(app.published ? [app.published] : []),
    ];

    for (const version of versions) {
      for (const cron of version.crons) {
        const hosts = crons[cron] ?? [];

        if (!hosts.includes(app.hostname)) hosts.push(app.hostname);
        crons[cron] = hosts.sort();
      }
    }
  }

  // Older runtime releases expect the empty queues map when reading stored schedules.
  return { crons, queues: {} };
};

export const createCloudflareEvents = (
  storage: R2Bucket,
  database: Database,
  provisioner: ReturnType<typeof createCloudflareProvisioner>,
  runtimeName: string,
) => {
  const read = async () => {
    const object = await storage.get(key);

    return {
      object,
      value: object
        ? registry.parse(await object.json())
        : { apps: {}, configuration: { crons: {} } },
    };
  };

  const change = async (update: (apps: z.infer<typeof registry>["apps"]) => void) => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const { object, value } = await read();
      update(value.apps);
      const body = JSON.stringify({ apps: value.apps, configuration: configuration(value.apps) });

      const written = await storage.put(key, body, {
        onlyIf: object ? { etagMatches: object.etag } : { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      });

      if (written) return;
    }

    throw new Error("Event registration changed concurrently; retry the deployment");
  };

  const { client, account, call } = provisioner;

  const syncCrons = () =>
    updateCloudflareSubscription(
      database,
      `${provisioner.scope}/schedules`,
      z.array(z.string()),
      async () =>
        z
          .object({ schedules: z.array(z.object({ cron: z.string() })) })
          .parse(
            await call("read Worker schedules", () =>
              client.workers.scripts.schedules.get(runtimeName, account),
            ),
          )
          .schedules.map((item) => item.cron)
          .sort(),
      async () => Object.keys((await read()).value.configuration.crons).sort(),
      async (crons) => {
        await call("update Worker schedules", () =>
          client.workers.scripts.schedules.update(runtimeName, {
            ...account,
            body: crons.map((cron) => ({ cron })),
          }),
        );
      },
    );

  return {
    async remove(appId: string, hostname: string) {
      await change((apps) => {
        const current = apps[appId];
        apps[appId] = {
          hostname,
          sequence: current?.sequence ?? 0,
          deleted: true,
          published: null,
          pending: {},
        };
      });
      await syncCrons();
    },
    registered: async (appId: string) => (await read()).value.apps[appId] !== undefined,
    async stage(id: string, app: z.infer<typeof contract.publishedApp>, sequence: number) {
      await change((apps) => {
        const current = apps[app.appId] ?? {
          deleted: false,
          hostname: app.hostname,
          sequence: 0,
          published: null,
          pending: {},
        };

        if (current.deleted)
          throw new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });

        if (sequence < current.sequence) return;
        const staged = events.parse(app.metadata);
        apps[app.appId] = {
          ...current,
          pending: {
            ...current.pending,
            [id]: {
              sequence,
              events: staged,
              activating: current.pending[id]?.activating ?? false,
            },
          },
        };
      });

      try {
        await syncCrons();
      } catch (error) {
        if (error instanceof Error && cloudflareSubscriptionRejected(error))
          await change((apps) => {
            const current = apps[app.appId];

            // Only discard stages that have never attempted the host switch.
            // An earlier attempt may have activated despite losing its response.
            if (current?.pending[id] && !current.pending[id].activating) delete current.pending[id];
          });
        throw error;
      }
    },
    async beginActivation(id: string, appId: string) {
      await change((apps) => {
        if (apps[appId]?.deleted)
          throw new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });
        const staged = apps[appId]?.pending[id];

        if (!staged) throw new Error("App event registration is not staged");
        staged.activating = true;
      });
    },
    async publish(app: z.infer<typeof contract.publishedApp>, sequence: number) {
      await change((apps) => {
        const current = apps[app.appId];

        if (!current) throw new Error("App events have not been staged");

        if (current.deleted)
          throw new InvalidOperation({ code: "CONFLICT", message: "App is being deleted" });

        // A failed activation can still have reached R2 after losing its response.
        // Retain staged routes until a confirmed newer activation fences it out.
        for (const [pendingId, entry] of Object.entries(current.pending))
          if (entry.sequence <= sequence) delete current.pending[pendingId];

        if (sequence >= current.sequence) {
          current.sequence = sequence;
          current.published = events.parse(app.metadata);
        }
      });
      await syncCrons();
    },
  };
};
