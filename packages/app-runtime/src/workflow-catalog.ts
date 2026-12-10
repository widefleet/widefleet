import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import { authRoute, authRouteKey } from "@platform/auth-proxy/publication";
import {
  nextCronOccurrence,
  parseCron,
  workflowEventType,
  workflowInstanceId,
  workflowName,
  workflowRequest,
  workflowRestartOptions,
  workflowRestartFrom,
} from "@platform/contracts";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { z } from "zod";
import { servingApp } from "./hosts.ts";
import { OrganizationSuspended, requireOrganizationAvailability } from "./availability.ts";
import { reportRuntimeException } from "./runtime-errors.ts";
import { readAppCaller } from "./app-caller.ts";
import type { ParentEnvironment, PublishedApp } from "./types.ts";
import {
  workflowOptions,
  nativeStepName,
  stepId,
  type CreateOptions,
  type WorkflowValue,
  type Start,
} from "./workflow-protocol.ts";

const scopeSchema = z.strictObject({
  appId: z.uuid(),
  hostname: z.string().regex(/^[a-z0-9.-]+$/),
  workflow: workflowName,
});

export type WorkflowScope = z.infer<typeof scopeSchema>;

export type InstanceInput =
  | { type: string; payload: WorkflowValue }
  | z.input<typeof workflowRestartOptions>
  | { rollback?: boolean };

type RecordEntry = {
  creation: Omit<CreateOptions, "id" | "params">;
  id: string;
  nativeId: string;
  createdAt: string;
  start: Start;
  started: boolean;
};

const key = (workflow: string, id: string) => `instance/${workflow}/${id}`;

const declares = (app: PublishedApp, workflow: string) =>
  app.metadata.bindings.some(
    (binding) => binding.type === "workflow" && binding.workflow_name === workflow,
  );

type Occurrence = { workflow: string; cron: string; at: number };

// The schedules of the version an app serves. `through` is the time up to which
// occurrences are handled; `due` holds occurrences whose start failed, until it
// succeeds or a later occurrence of the same schedule replaces it.
type ScheduleState = { appId: string; hostname: string; through: number; due: Occurrence[] };

const scheduleKey = "schedule";

const retryDelay = 60_000;

// Native Workflows retain finished instances for at most 30 days, so older
// scheduled entries could only list as expired.
const scheduledRetention = 30 * 86_400_000;

const schedulesOf = (app: PublishedApp) =>
  app.metadata.bindings.flatMap((binding) =>
    binding.type === "workflow"
      ? (binding.schedules ?? []).map((cron) => ({ workflow: binding.workflow_name, cron }))
      : [],
  );

const sameSchedule = (left: Omit<Occurrence, "at">, right: Omit<Occurrence, "at">) =>
  left.workflow === right.workflow && left.cron === right.cron;

// Scheduled IDs sort by occurrence, so expired entries are found by key range.
const scheduledPrefix = "scheduled-";

const scheduledTime = (at: number) =>
  new Date(at)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\d{2}\.\d{3}Z$/, "Z");

const scheduledId = async (occurrence: Occurrence) => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(occurrence.cron));

  const hash = Array.from(new Uint8Array(digest).slice(0, 4), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return `${scheduledPrefix}${scheduledTime(occurrence.at)}-${hash}`;
};

// How long the steps of an instance a person started act for that person.
const starterLifetime = 86_400_000;

const missing = (cause: unknown) =>
  cause instanceof Error && /not.found|does not exist/i.test(cause.message);

class WorkflowAdmissionError extends Error {}

// The organization the app's sign-in admits people for, which their delegations name.
const appOrganization = async (environment: ParentEnvironment, hostname: string, appId: string) => {
  const value = await environment.AUTH_CONFIG.get(authRouteKey(hostname));

  if (value === null) return undefined;
  const route = authRoute.parse(JSON.parse(value));

  return route.appId === appId ? route.organizationId : undefined;
};

export const workflowCatalog = (environment: ParentEnvironment, appId: string) =>
  inJurisdiction(
    environment.WIDEFLEET_WORKFLOW_CATALOG,
    environment.WIDEFLEET_JURISDICTION,
  ).getByName(appId);

export class WorkflowCatalog extends DurableObject<ParentEnvironment> {
  protected createNative(
    options: WorkflowInstanceCreateOptions<Start> & { id: string; params: Start },
  ) {
    return this.env.WIDEFLEET_WORKFLOWS.create(options);
  }
  private async requireExecution(scope: WorkflowScope) {
    if (this.env["WIDEFLEET_HTTP_AVAILABILITY"] !== "kv") return;

    try {
      const value = await this.env.AUTH_CONFIG.get(authRouteKey(scope.hostname));

      if (value === null) throw new Error("Workflow app organization is not published");
      const route = authRoute.parse(JSON.parse(value));

      if (route.appId !== scope.appId)
        throw new Error("Workflow app authorization is being updated");
      await requireOrganizationAvailability(this.env, route.organizationId);
    } catch (cause) {
      throw new WorkflowAdmissionError(
        cause instanceof Error ? cause.message : "Workflow admission failed",
        { cause },
      );
    }
  }
  protected async restartTarget(from: z.infer<typeof workflowRestartFrom>) {
    // celld's adapter prepares each operation in a separate native checkpoint.
    return workflowRestartFrom.parse({ name: await nativeStepName(stepId(from)), type: "do" });
  }
  protected status(instance: WorkflowInstance) {
    return instance.status();
  }
  private async active(scope: WorkflowScope) {
    scopeSchema.parse(scope);

    if (await this.ctx.storage.get<boolean>("deleted")) throw new Error("App is being deleted");
    const app = await servingApp(this.env, scope.hostname, { appId: scope.appId });

    if (!app || app.appId !== scope.appId) throw new Error("App is not published");

    return app;
  }
  private async remove(name: string, record: RecordEntry) {
    try {
      await (await this.env.WIDEFLEET_WORKFLOWS.get(record.nativeId)).delete();
    } catch (error) {
      if (!missing(error)) throw error;
    }

    await this.ctx.storage.delete(name);
  }
  private async confirm(record: RecordEntry) {
    if (!record.started) {
      record.started = true;
      delete record.start.params;
      await this.ctx.storage.put(key(record.start.workflow, record.id), record);
    }
  }
  private async native(record: RecordEntry) {
    const instance = await this.env.WIDEFLEET_WORKFLOWS.get(record.nativeId);

    // Creation can succeed before the catalog confirms it. Finding that
    // instance repairs the catalog without starting any new execution.
    await this.confirm(record);

    return instance;
  }
  private async readStatus(record: RecordEntry) {
    try {
      return await this.status(await this.native(record));
    } catch (error) {
      if (record.started || !missing(error)) throw error;

      return {
        status: "unknown" as const,
        error: {
          name: "WorkflowInstanceUnavailable",
          message: "Workflow creation was not confirmed and its native instance is missing",
        },
      };
    }
  }
  private async start(record: RecordEntry) {
    await this.requireExecution(record.start);
    await this.ctx.storage.put(key(record.start.workflow, record.id), record);
    let instance;

    try {
      const options: WorkflowInstanceCreateOptions<Start> & { id: string; params: Start } = {
        id: record.nativeId,
        params: record.start,
      };

      if (record.creation.locationHint) options.locationHint = record.creation.locationHint;

      if (record.creation.retention) {
        options.retention = {};

        if (record.creation.retention.successRetention !== undefined)
          options.retention.successRetention = record.creation.retention.successRetention;

        if (record.creation.retention.errorRetention !== undefined)
          options.retention.errorRetention = record.creation.retention.errorRetention;
      }

      instance = await this.createNative(options);
    } catch (error) {
      // A failed response does not prove creation failed. Recover an existing
      // instance, but never issue another create from a lookup.
      try {
        return await this.native(record);
      } catch {
        throw error;
      }
    }

    await this.confirm(record);

    return instance;
  }
  // The person whose call creates instances. Steps that already act for a starter, even past
  // their day, schedules and management requests start instances without one, so no run
  // extends a starter's day. Read once per call, before any instance starts.
  private async starter(scope: WorkflowScope, proof?: string): Promise<Start["starter"]> {
    if (proof === undefined) return undefined;

    const organizationId = await appOrganization(this.env, scope.hostname, scope.appId);

    if (organizationId === undefined)
      throw new Error("Workflow app authorization is being updated");

    const assertion = await readAppCaller(
      this.env.WIDEFLEET_CONTROL_TOKEN,
      scope.appId,
      organizationId,
      proof,
    );

    if (assertion.workflow) return undefined;

    if (assertion.expiresAt <= Date.now()) throw new Error("App caller is expired");

    return {
      caller: assertion.caller,
      organizationId,
      expiresAt: Date.now() + starterLifetime,
    };
  }
  private async createInstance(
    scope: WorkflowScope,
    options: z.infer<typeof workflowOptions>,
    starter?: Start["starter"],
  ) {
    const app = await this.active(scope);

    if (!declares(app, scope.workflow))
      throw new Error("Workflow is not declared by the current deployment");
    const id = options.id ?? crypto.randomUUID();
    const name = key(scope.workflow, id);
    const previous = await this.ctx.storage.get<RecordEntry>(name);

    if (previous) throw new Error("Workflow instance already exists");

    const record = {
      creation: { retention: options.retention, locationHint: options.locationHint },
      id,
      nativeId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      started: false,
      start: {
        ...scope,
        id,
        version: app.version,
        params: options.params,
        ...(starter && { starter }),
      },
    };

    await this.start(record);

    return { id };
  }
  async create(scope: WorkflowScope, options: CreateOptions = {}, proof?: string) {
    const starter = await this.starter(scopeSchema.parse(scope), proof);

    return this.ctx.blockConcurrencyWhile(() =>
      this.createInstance(scopeSchema.parse(scope), workflowOptions.parse(options), starter),
    );
  }
  async createBatch(scope: WorkflowScope, batch: CreateOptions[], proof?: string) {
    const starter = await this.starter(scopeSchema.parse(scope), proof);

    return this.ctx.blockConcurrencyWhile(async () => {
      scopeSchema.parse(scope);
      const options = z.array(workflowOptions).min(1).max(100).parse(batch);
      const created = [];

      for (const option of options) {
        if (option.id && (await this.ctx.storage.get(key(scope.workflow, option.id)))) continue;
        created.push(await this.createInstance(scope, option, starter));
      }

      return created;
    });
  }
  deleteBatch(scope: WorkflowScope, ids: string[]) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const parsed = z.array(workflowInstanceId).min(1).max(100).parse(ids);

      const outcomes = new Map<
        string,
        { id: string } | { id: string; code: number; message: string }
      >();

      for (const id of new Set(parsed)) {
        try {
          await this.operate(scope, id, "delete");
          outcomes.set(id, { id });
        } catch (cause) {
          outcomes.set(id, {
            id,
            code: missing(cause) ? 10400 : 10001,
            message: missing(cause)
              ? "workflows.api.error.instance.not_found"
              : "workflows.api.error.internal_server",
          });
        }
      }

      const deleted: { id: string }[] = [];
      const errors: { id: string; code: number; message: string }[] = [];

      for (const id of parsed) {
        const result = outcomes.get(id);

        if (!result) throw new Error("Missing deletion result");

        if ("code" in result) errors.push(result);
        else deleted.push(result);
      }

      return { deleted, errors };
    });
  }
  get(scope: WorkflowScope, id: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.active(scope);

      const record = await this.ctx.storage.get<RecordEntry>(
        key(scope.workflow, workflowInstanceId.parse(id)),
      );

      if (!record) throw new Error("Workflow instance not found");

      // Catalog handles remain usable for inspecting and deleting failed
      // creations or expired instances; obtaining a handle never starts work.
      return { id };
    });
  }
  private async operate(scope: WorkflowScope, id: string, action: string, input?: InstanceInput) {
    await this.active(scope);
    const name = key(scope.workflow, workflowInstanceId.parse(id));
    const record = await this.ctx.storage.get<RecordEntry>(name);

    if (!record) throw new Error("Workflow instance not found");

    if (action === "delete") {
      await this.remove(name, record);

      return null;
    }

    if (action === "status") return this.readStatus(record);

    if (action === "resume" || action === "restart") await this.requireExecution(scope);
    const instance = await this.native(record);

    switch (action) {
      case "sendEvent":
        await instance.sendEvent(
          z.strictObject({ type: workflowEventType, payload: z.unknown() }).parse(input),
        );
        break;
      case "pause":
        await instance.pause();
        break;
      case "resume":
        await instance.resume();
        break;
      case "restart": {
        const { from } = workflowRestartOptions.parse(input === undefined ? {} : input);

        if (from) {
          try {
            await instance.restart({
              from: await this.restartTarget(from),
            });
          } catch (cause) {
            if (cause instanceof Error && cause.message.includes("restart() could not find"))
              throw new Error(
                `Workflow history has no ${from.type} step ${JSON.stringify(from.name)} occurrence ${from.count}`,
              );
            throw cause;
          }
        } else await instance.restart();
        break;
      }

      case "terminate":
        if (input !== undefined)
          z.strictObject({ rollback: z.literal(false).optional() }).parse(input);
        await instance.terminate();
        break;
      default:
        throw new Error("Unsupported Workflow operation");
    }

    return null;
  }
  instance(scope: WorkflowScope, id: string, action: string, input?: InstanceInput) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.operate(scopeSchema.parse(scope), id, action, input),
    );
  }
  manage(scope: WorkflowScope, requestId: string, input: z.infer<typeof workflowRequest>) {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.active(scope);
      const request = workflowRequest.parse(input);

      if (request.workflow !== scope.workflow) throw new Error("Workflow scope mismatch");

      if (request.action === "list") {
        const prefix = `instance/${scope.workflow}/`;

        if (request.cursor && !request.cursor.startsWith(prefix)) throw new Error("Invalid cursor");
        const options: DurableObjectListOptions = { prefix, limit: 101 };

        if (request.cursor) options.startAfter = request.cursor;
        const records = await this.ctx.storage.list<RecordEntry>(options);
        const page = [...records].slice(0, 100);

        const instances = await Promise.all(
          page.map(async ([, record]) => {
            const item = {
              id: record.id,
              version: record.start.version,
              createdAt: record.createdAt,
            };

            try {
              const state = await this.readStatus(record);

              if (state.status === "unknown" && state.error)
                return { ...item, status: state.status, error: state.error };

              return { ...item, status: state.status };
            } catch (error) {
              if (!missing(error)) throw error;

              return { ...item, status: "expired" };
            }
          }),
        );

        return { instances, cursor: records.size > 100 ? (page.at(-1)?.[0] ?? null) : null };
      }

      if (request.action === "status") return this.operate(scope, request.id, "status");
      const operationKey = `operation/${z.uuid().parse(requestId)}`;

      const previous = await this.ctx.storage.get<{
        request: string;
        complete: boolean;
        result?: WorkflowValue;
      }>(operationKey);

      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(JSON.stringify(request)),
      );

      const fingerprint = Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");

      if (previous) {
        if (previous.request !== fingerprint)
          throw new Error("Operation ID already used for another request");

        if (!previous.complete)
          throw new Error(
            "Previous operation outcome is unknown; inspect the instance before submitting another operation",
          );

        return previous.result;
      }

      // Record intent first. A retried agent job must never send an event or
      // restart twice after an ambiguous connection failure.
      await this.ctx.storage.put(operationKey, { request: fingerprint, complete: false });
      let result;

      try {
        result =
          request.action === "create"
            ? await this.createInstance(
                scope,
                workflowOptions.parse({ id: request.id, params: request.params }),
              )
            : await this.operate(
                scope,
                request.id,
                request.action,
                request.action === "sendEvent"
                  ? request.event
                  : request.action === "restart"
                    ? { from: request.from }
                    : undefined,
              );
      } catch (error) {
        // Admission errors occur before native execution. Keep ambiguous native
        // failures reserved, but let a rejected request retry after unblocking.
        if (error instanceof WorkflowAdmissionError) {
          await this.ctx.storage.delete(operationKey);
          // Throwing from blockConcurrencyWhile resets the object. Persist the
          // deletion first so that reset cannot leave the request ID reserved.
          await this.ctx.storage.sync();
        }

        throw error;
      }

      await this.ctx.storage.put(operationKey, { request: fingerprint, complete: true, result });

      return result;
    });
  }
  // Sets the alarm for the schedules of the version the app now serves. Publishers
  // call it after every activation until it succeeds.
  schedule(appId: string, hostname: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const app = (await this.ctx.storage.get<boolean>("deleted"))
        ? null
        : await servingApp(this.env, hostname, { appId });

      const schedules = app?.appId === appId ? schedulesOf(app) : [];

      if (schedules.length === 0) {
        await this.ctx.storage.delete(scheduleKey);
        await this.ctx.storage.deleteAlarm();

        return null;
      }

      const previous = await this.ctx.storage.get<ScheduleState>(scheduleKey);
      const alarm = await this.ctx.storage.getAlarm();
      const now = Date.now();

      // An alarm that is already due still starts its occurrences. Otherwise
      // nothing is owed, and new schedules count from now.
      const through = previous && alarm !== null && alarm <= now ? previous.through : now;

      const due =
        previous?.due.filter((entry) => schedules.some((item) => sameSchedule(item, entry))) ?? [];

      await this.ctx.storage.put(scheduleKey, { appId, hostname, through, due });
      await this.arm(schedules, through, due);

      return null;
    });
  }
  private async arm(schedules: Omit<Occurrence, "at">[], through: number, due: Occurrence[]) {
    let next = due.length ? Date.now() + retryDelay : null;

    for (const { cron } of schedules) {
      const at = nextCronOccurrence(parseCron(cron), through);

      if (at !== null && (next === null || at < next)) next = at;
    }

    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }
  override async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const state = await this.ctx.storage.get<ScheduleState>(scheduleKey);

      if (!state || (await this.ctx.storage.get<boolean>("deleted"))) return;
      const now = Date.now();
      let app;

      try {
        app = await servingApp(this.env, state.hostname, { appId: state.appId });
      } catch {
        // The publication is unreadable for now; try again without losing occurrences.
        await this.ctx.storage.setAlarm(now + retryDelay);

        return;
      }

      const schedules = app?.appId === state.appId ? schedulesOf(app) : [];

      if (!app || schedules.length === 0) {
        await this.ctx.storage.delete(scheduleKey);

        return;
      }

      // Each schedule starts its latest occurrence since the last alarm. After
      // downtime, earlier occurrences are skipped, as with Cron Triggers.
      let due = state.due.filter((entry) => schedules.some((item) => sameSchedule(item, entry)));

      for (const schedule of schedules) {
        const cron = parseCron(schedule.cron);
        let latest = null;

        for (
          let at = nextCronOccurrence(cron, state.through);
          at !== null && at <= now;
          at = nextCronOccurrence(cron, at)
        )
          latest = at;

        if (latest !== null)
          due = [
            ...due.filter((entry) => !sameSchedule(entry, schedule)),
            { ...schedule, at: latest },
          ];
      }

      const failed = [];

      for (const occurrence of due) {
        try {
          await this.startScheduled(app, occurrence);
        } catch (cause) {
          // A suspended organization skips its occurrences. Any other failure is
          // retried until a later occurrence replaces it.
          const suspended =
            cause instanceof WorkflowAdmissionError && cause.cause instanceof OrganizationSuspended;

          if (!suspended) failed.push(occurrence);

          if (!(cause instanceof WorkflowAdmissionError))
            reportRuntimeException(cause, this.env, {
              operation: "workflow_schedule",
              appId: app.appId,
              deploymentId: app.deploymentId,
            });
        }
      }

      await this.ctx.storage.put(scheduleKey, { ...state, through: now, due: failed });
      await this.arm(schedules, now, failed);

      try {
        await this.expire(schedules, now);
      } catch (cause) {
        // The next alarm continues where this one stopped.
        reportRuntimeException(cause, this.env, {
          operation: "workflow_schedule",
          appId: app.appId,
        });
      }
    });
  }
  private async startScheduled(app: PublishedApp, occurrence: Occurrence) {
    const id = await scheduledId(occurrence);
    const name = key(occurrence.workflow, id);
    const previous = await this.ctx.storage.get<RecordEntry>(name);

    // A start interrupted after its entry was written continues with the same
    // native ID instead of creating a second instance.
    if (previous) {
      if (!previous.started) await this.start(previous);

      return;
    }

    await this.start({
      creation: {},
      id,
      nativeId: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
      started: false,
      start: {
        appId: app.appId,
        hostname: app.hostname,
        workflow: occurrence.workflow,
        id,
        version: app.version,
        schedule: { cron: occurrence.cron, scheduledTime: occurrence.at },
      },
    });
  }
  // Removes finished scheduled instances past native retention, oldest first,
  // a page per alarm. Instances started with a chosen ID stay.
  private async expire(schedules: Omit<Occurrence, "at">[], now: number) {
    for (const workflow of new Set(schedules.map((schedule) => schedule.workflow))) {
      const prefix = key(workflow, scheduledPrefix);

      const records = await this.ctx.storage.list<RecordEntry>({
        prefix,
        end: `${prefix}${scheduledTime(now - scheduledRetention)}`,
        limit: 100,
      });

      for (const [name, record] of records) {
        if (!record.start.schedule) continue;
        let status;

        try {
          ({ status } = await this.readStatus(record));
        } catch (error) {
          if (!missing(error)) throw error;
          status = "expired";
        }

        if (["complete", "errored", "terminated", "unknown", "expired"].includes(status))
          await this.remove(name, record);
      }
    }
  }
  purge() {
    return this.ctx.blockConcurrencyWhile(async () => {
      await this.ctx.storage.put("deleted", true);
      const records = await this.ctx.storage.list<RecordEntry>({ prefix: "instance/", limit: 100 });

      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.delete(scheduleKey);

      for (const [name, record] of records) await this.remove(name, record);

      const operations = await this.ctx.storage.list({ prefix: "operation/", limit: 100 });

      if (operations.size) await this.ctx.storage.delete([...operations.keys()]);

      return { done: records.size < 100 && operations.size < 100 };
    });
  }
}

export class WorkflowBinding extends WorkerEntrypoint<ParentEnvironment, WorkflowScope> {
  // `proof` is the delegation of the person whose call is creating the instances, if any.
  create(options?: CreateOptions, proof?: string) {
    return workflowCatalog(this.env, this.ctx.props.appId).create(this.ctx.props, options, proof);
  }
  createBatch(batch: CreateOptions[], proof?: string) {
    return workflowCatalog(this.env, this.ctx.props.appId).createBatch(
      this.ctx.props,
      batch,
      proof,
    );
  }
  deleteBatch(ids: string[]) {
    return workflowCatalog(this.env, this.ctx.props.appId).deleteBatch(this.ctx.props, ids);
  }
  get(id: string) {
    return workflowCatalog(this.env, this.ctx.props.appId).get(this.ctx.props, id);
  }
  instance(id: string, action: string, input?: InstanceInput) {
    return workflowCatalog(this.env, this.ctx.props.appId).instance(
      this.ctx.props,
      id,
      action,
      input,
    );
  }
}
