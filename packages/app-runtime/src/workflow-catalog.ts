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
  type appCaller,
} from "@platform/contracts";
import { inJurisdiction } from "@platform/contracts/jurisdiction";
import { z } from "zod";
import { readApp } from "./catalog.ts";
import { OrganizationSuspended, requireOrganizationAvailability } from "./availability.ts";
import { reportRuntimeException } from "./runtime-errors.ts";
import { readAppCaller } from "./app-caller.ts";
import { askPerson } from "./app-questions.ts";
import { askMcpRun } from "./mcp-runs.ts";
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

// `schedule` names a schedule app code created; declared schedules have none.
type Occurrence = { workflow: string; cron: string; at: number; schedule?: string };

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
  left.workflow === right.workflow && left.cron === right.cron && left.schedule === right.schedule;

// Scheduled IDs sort by occurrence, so expired entries are found by key range.
const scheduledPrefix = "scheduled-";

const scheduledTime = (at: number) =>
  new Date(at)
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\d{2}\.\d{3}Z$/, "Z");

const scheduledId = async (occurrence: Occurrence) => {
  // Two people's schedules on the same cron start separate instances.
  const source =
    occurrence.schedule === undefined ? occurrence.cron : `schedule/${occurrence.schedule}`;

  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));

  // Schedules app code names freely get a longer hash than the few declared crons.
  const length = occurrence.schedule === undefined ? 4 : 12;

  const hash = Array.from(new Uint8Array(digest).slice(0, length), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return `${scheduledPrefix}${scheduledTime(occurrence.at)}-${hash}`;
};

// How long the steps of an instance a person started act for that person.
const starterLifetime = 86_400_000;

// A schedule app code created. It works for the person whose call created it, if any; `at` is
// its next occurrence, or the occurrence whose start failed until it succeeds or a later one
// replaces it. `due` is when the alarm handles it, under the key `next` names.
type CreatedSchedule = {
  appId: string;
  hostname: string;
  id: string;
  workflow: string;
  cron: string;
  params?: WorkflowValue;
  person?: { caller: z.infer<typeof appCaller>; organizationId: string };
  createdAt: string;
  at: number;
  next: string;
};

const createdKey = (workflow: string, id: string) => `created/${workflow}/${id}`;

// Due schedules sort by time, so the alarm reads those due by key range.
const dueKey = (due: number, workflow: string, id: string) =>
  `due/${String(due).padStart(16, "0")}/${workflow}/${id}`;

const dueTime = (name: string) => Number(name.split("/")[1]);

const scheduleOptions = z.strictObject({
  id: workflowInstanceId.optional(),
  params: z.custom<WorkflowValue>().optional(),
});

export type ScheduleOptions = z.input<typeof scheduleOptions>;

// How a schedule reads for app code and management.
const scheduleView = (schedule: CreatedSchedule) => ({
  id: schedule.id,
  cron: schedule.cron,
  params: schedule.params,
  person: schedule.person
    ? { id: schedule.person.caller.subject, name: schedule.person.caller.name }
    : null,
  next: new Date(schedule.at).toISOString(),
});

const dueBatch = 50;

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
    // The self-hosted adapter prepares each operation in a separate native checkpoint.
    return workflowRestartFrom.parse({ name: await nativeStepName(stepId(from)), type: "do" });
  }
  protected status(instance: WorkflowInstance) {
    return instance.status();
  }
  private async active(scope: WorkflowScope) {
    scopeSchema.parse(scope);

    if (await this.ctx.storage.get<boolean>("deleted")) throw new Error("App is being deleted");
    const app = await readApp(this.env, `hosts/${scope.hostname}.json`, { appId: scope.appId });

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
  // The person whose call this is, with what their delegation allows. Steps that already act
  // for a starter, even past their day, schedules and management requests have none, so no
  // run extends a starter's day.
  private async person(scope: WorkflowScope, proof?: string) {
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

    return { assertion, organizationId };
  }
  // The person whose call creates instances, read once per call before any instance starts.
  private async starter(scope: WorkflowScope, proof?: string): Promise<Start["starter"]> {
    const person = await this.person(scope, proof);

    return (
      person && {
        caller: person.assertion.caller,
        organizationId: person.organizationId,
        expiresAt: Date.now() + starterLifetime,
      }
    );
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

      if (request.action === "schedules") {
        const prefix = createdKey(scope.workflow, "");

        if (request.cursor && !request.cursor.startsWith(prefix)) throw new Error("Invalid cursor");
        const options: DurableObjectListOptions = { prefix, limit: 101 };

        if (request.cursor) options.startAfter = request.cursor;
        const schedules = await this.ctx.storage.list<CreatedSchedule>(options);
        const page = [...schedules].slice(0, 100);

        return {
          schedules: page.map(([, schedule]) => scheduleView(schedule)),
          cursor: schedules.size > 100 ? (page.at(-1)?.[0] ?? null) : null,
        };
      }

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
            : request.action === "cancelSchedule"
              ? await this.removeSchedule(scope.workflow, request.id)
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
  // Creates or replaces a schedule of app code. One a person's call creates works for that
  // person, so Widefleet asks them first, where they work: on their open page or in their
  // agent's client.
  async addSchedule(
    scope: WorkflowScope,
    cron: string,
    input: ScheduleOptions = {},
    proof?: string,
  ) {
    scopeSchema.parse(scope);
    const options = scheduleOptions.parse(input);
    const parsed = parseCron(cron);
    const app = await this.active(scope);

    if (!declares(app, scope.workflow))
      throw new Error("Workflow is not declared by the current deployment");
    structuredClone(options.params);
    const at = nextCronOccurrence(parsed, Date.now());

    if (at === null) throw new Error("The schedule has no future occurrence");
    const person = await this.person(scope, proof);

    if (person) {
      const name = app.displayName ?? app.hostname;

      const inputRequests = {
        schedule: {
          message: `Let ${name} run ${scope.workflow} for you on this schedule?\n\nSchedule: ${cron} (UTC)\nNext run: ${new Date(at).toISOString().replace("T", " ").slice(0, 16)} UTC\n\nIt works with your connected accounts until the schedule is removed.`,
          requestedSchema: { type: "object" as const, properties: {} },
        },
      };

      const { assertion } = person;

      const responses = assertion.run
        ? await askMcpRun(this.env, assertion.run, inputRequests, assertion.expiresAt)
        : await askPerson(
            this.env,
            scope.appId,
            assertion.caller,
            inputRequests,
            assertion.expiresAt,
          );

      if (responses === null) return { status: "approval_required" as const };

      if (responses["schedule"]?.action !== "accept") return { status: "declined" as const };
    }

    return this.ctx.blockConcurrencyWhile(async () => {
      // The person may have answered after a deployment or the first occurrence.
      if (!declares(await this.active(scope), scope.workflow))
        throw new Error("Workflow is not declared by the current deployment");

      const next = nextCronOccurrence(parsed, Date.now());

      if (next === null) throw new Error("The schedule has no future occurrence");
      const id = options.id ?? crypto.randomUUID();
      const previous = await this.ctx.storage.get<CreatedSchedule>(createdKey(scope.workflow, id));

      const schedule: CreatedSchedule = {
        appId: scope.appId,
        hostname: scope.hostname,
        id,
        workflow: scope.workflow,
        cron,
        ...(options.params !== undefined && { params: options.params }),
        ...(person && {
          person: { caller: person.assertion.caller, organizationId: person.organizationId },
        }),
        createdAt: new Date().toISOString(),
        at: next,
        next: previous?.next ?? "",
      };

      await this.due(schedule, next);
      const alarm = await this.ctx.storage.getAlarm();

      if (alarm === null || next < alarm) await this.ctx.storage.setAlarm(next);

      return { status: "scheduled" as const, schedule: scheduleView(schedule) };
    });
  }
  async listSchedules(scope: WorkflowScope) {
    scopeSchema.parse(scope);

    const schedules = await this.ctx.storage.list<CreatedSchedule>({
      prefix: createdKey(scope.workflow, ""),
    });

    return [...schedules.values()].map(scheduleView);
  }
  cancelSchedule(scope: WorkflowScope, id: string) {
    scopeSchema.parse(scope);

    return this.ctx.blockConcurrencyWhile(() =>
      this.removeSchedule(scope.workflow, workflowInstanceId.parse(id)),
    );
  }
  private async removeSchedule(workflow: string, id: string) {
    const name = createdKey(workflow, id);
    const schedule = await this.ctx.storage.get<CreatedSchedule>(name);

    if (!schedule) return { cancelled: false };
    await this.ctx.storage.delete([name, schedule.next]);

    return { cancelled: true };
  }
  // Sets the alarm for the schedules of the version the app now serves. Publishers
  // call it after every activation until it succeeds.
  schedule(appId: string, hostname: string) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const app = (await this.ctx.storage.get<boolean>("deleted"))
        ? null
        : await readApp(this.env, `hosts/${hostname}.json`, { appId });

      const schedules = app?.appId === appId ? schedulesOf(app) : [];

      if (schedules.length === 0) {
        await this.ctx.storage.delete(scheduleKey);
        // Schedules app code created keep running across deployments.
        await this.arm([], Date.now(), []);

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

    const [first] = (await this.ctx.storage.list({ prefix: "due/", limit: 1 })).keys();

    if (first !== undefined && (next === null || dueTime(first) < next)) next = dueTime(first);

    if (next === null) await this.ctx.storage.deleteAlarm();
    else await this.ctx.storage.setAlarm(next);
  }
  override async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      if (await this.ctx.storage.get<boolean>("deleted")) return;

      const state = await this.ctx.storage.get<ScheduleState>(scheduleKey);
      const now = Date.now();

      await this.startCreated(now);

      if (!state) {
        await this.expireCreated(now);
        await this.arm([], now, []);

        return;
      }

      let app;

      try {
        app = await readApp(this.env, `hosts/${state.hostname}.json`, { appId: state.appId });
      } catch {
        // The publication is unreadable for now; try again without losing occurrences.
        await this.ctx.storage.setAlarm(now + retryDelay);

        return;
      }

      const schedules = app?.appId === state.appId ? schedulesOf(app) : [];

      if (!app || schedules.length === 0) {
        await this.ctx.storage.delete(scheduleKey);
        await this.arm([], now, []);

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
        await this.expire(app, now);
      } catch (cause) {
        // The next alarm continues where this one stopped.
        reportRuntimeException(cause, this.env, {
          operation: "workflow_schedule",
          appId: app.appId,
        });
      }
    });
  }
  private async startScheduled(
    app: PublishedApp,
    occurrence: Occurrence,
    created?: CreatedSchedule,
  ) {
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
        ...(created?.params !== undefined && { params: created.params }),
        ...(created?.person && {
          starter: { ...created.person, expiresAt: Date.now() + starterLifetime },
        }),
      },
    });
  }
  // Starts the due occurrences of schedules app code created, a batch per alarm. Like declared
  // schedules, each starts its latest occurrence, and a failed start is retried until a later
  // occurrence replaces it.
  private async startCreated(now: number) {
    const due = await this.ctx.storage.list<string>({
      prefix: "due/",
      end: dueKey(now + 1, "", ""),
      limit: dueBatch,
    });

    for (const [next, name] of due) {
      const schedule = await this.ctx.storage.get<CreatedSchedule>(name);

      // The key stays until the schedule's next time replaces it, so a reset retries it.
      if (!schedule || schedule.next !== next) {
        await this.ctx.storage.delete(next);
        continue;
      }

      const cron = parseCron(schedule.cron);
      let latest = schedule.at;

      for (
        let at = nextCronOccurrence(cron, latest);
        at !== null && at <= now;
        at = nextCronOccurrence(cron, at)
      )
        latest = at;

      let app;

      try {
        app = await readApp(this.env, `hosts/${schedule.hostname}.json`, { appId: schedule.appId });
      } catch {
        // The publication is unreadable for now; try again without losing the occurrence.
        await this.due({ ...schedule, at: latest }, now + retryDelay);
        continue;
      }

      const occurrence = { workflow: schedule.workflow, cron: schedule.cron, at: latest };

      // A deployment that removed the Workflow skips its occurrences until one declares it again.
      if (app?.appId === schedule.appId && latest <= now && declares(app, schedule.workflow))
        try {
          await this.startScheduled(app, { ...occurrence, schedule: schedule.id }, schedule);
        } catch (cause) {
          const suspended =
            cause instanceof WorkflowAdmissionError && cause.cause instanceof OrganizationSuspended;

          if (!(cause instanceof WorkflowAdmissionError))
            reportRuntimeException(cause, this.env, {
              operation: "workflow_schedule",
              appId: schedule.appId,
            });

          if (!suspended) {
            await this.due({ ...schedule, at: latest }, now + retryDelay);
            continue;
          }
        }

      const at = nextCronOccurrence(cron, Math.max(now, latest));

      if (at === null) await this.ctx.storage.delete(name);
      else await this.due({ ...schedule, at }, at);
    }
  }
  // Expires finished instances of apps whose only schedules app code created.
  private async expireCreated(now: number) {
    const [schedule] = (
      await this.ctx.storage.list<CreatedSchedule>({ prefix: "created/", limit: 1 })
    ).values();

    if (!schedule) return;

    try {
      const app = await readApp(this.env, `hosts/${schedule.hostname}.json`, {
        appId: schedule.appId,
      });

      if (app?.appId === schedule.appId) await this.expire(app, now);
    } catch (cause) {
      // The next alarm continues where this one stopped.
      reportRuntimeException(cause, this.env, {
        operation: "workflow_schedule",
        appId: schedule.appId,
      });
    }
  }
  // Stores a created schedule and when the alarm handles it next.
  private async due(schedule: CreatedSchedule, due: number) {
    const next = dueKey(due, schedule.workflow, schedule.id);

    if (schedule.next !== next) await this.ctx.storage.delete(schedule.next);
    await this.ctx.storage.put(next, createdKey(schedule.workflow, schedule.id));
    await this.ctx.storage.put(createdKey(schedule.workflow, schedule.id), { ...schedule, next });
  }
  // Removes finished scheduled instances past native retention, oldest first,
  // a page per alarm. Instances started with a chosen ID stay.
  private async expire(app: PublishedApp, now: number) {
    const workflows = app.metadata.bindings.flatMap((binding) =>
      binding.type === "workflow" ? [binding.workflow_name] : [],
    );

    for (const workflow of new Set(workflows)) {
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

      const created = await this.ctx.storage.list({ prefix: "created/", limit: 100 });
      const due = await this.ctx.storage.list({ prefix: "due/", limit: 100 });

      if (created.size) await this.ctx.storage.delete([...created.keys()]);

      if (due.size) await this.ctx.storage.delete([...due.keys()]);

      return {
        done: records.size < 100 && operations.size < 100 && created.size < 100 && due.size < 100,
      };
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
  // `proof` is the delegation of the person whose call is creating the schedule, if any.
  schedule(cron: string, options?: ScheduleOptions, proof?: string) {
    return workflowCatalog(this.env, this.ctx.props.appId).addSchedule(
      this.ctx.props,
      cron,
      options,
      proof,
    );
  }
  listSchedules() {
    return workflowCatalog(this.env, this.ctx.props.appId).listSchedules(this.ctx.props);
  }
  cancelSchedule(id: string) {
    return workflowCatalog(this.env, this.ctx.props.appId).cancelSchedule(this.ctx.props, id);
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
