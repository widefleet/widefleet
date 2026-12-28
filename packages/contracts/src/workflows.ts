import { z } from "zod";
import { CronError, parseCron } from "./cron.ts";

export const workflowName = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/);

/**
 * The cron expressions that start a Workflow, as in the `schedules` field of a Wrangler
 * `workflows` entry. Each occurrence creates one instance.
 */
export const workflowSchedules = z
  .array(
    z
      .string()
      .max(256)
      .superRefine((expression, context) => {
        try {
          parseCron(expression);
        } catch (cause) {
          if (!(cause instanceof CronError)) throw cause;
          context.addIssue({
            code: "custom",
            message: `Invalid schedule "${expression}": ${cause.message}`,
          });
        }
      }),
  )
  .min(1)
  .max(32)
  .refine((schedules) => new Set(schedules).size === schedules.length, "Schedules must be unique");

export const workflowInstanceId = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/);

export const workflowEventType = z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/);

export const workflowStepName = z
  .string()
  .max(256)
  .refine((value) => !Array.from(value).some((character) => character.charCodeAt(0) < 32));

export const workflowRestartFrom = z.strictObject({
  name: workflowStepName,
  count: z.number().int().positive().default(1),
  type: z.enum(["do", "sleep", "waitForEvent"]).default("do"),
});

export const workflowRestartOptions = z.strictObject({ from: workflowRestartFrom.optional() });

const request = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("list"),
    workflow: workflowName,
    cursor: z.string().max(256).optional(),
  }),
  z.strictObject({
    action: z.literal("create"),
    workflow: workflowName,
    id: workflowInstanceId,
    params: z.json().optional(),
  }),
  z.strictObject({
    action: z.enum(["status", "pause", "resume", "terminate", "delete"]),
    workflow: workflowName,
    id: workflowInstanceId,
  }),
  workflowRestartOptions.extend({
    action: z.literal("restart"),
    workflow: workflowName,
    id: workflowInstanceId,
  }),
  // Schedules app code created, and removing one of them.
  z.strictObject({
    action: z.literal("schedules"),
    workflow: workflowName,
    cursor: z.string().max(256).optional(),
  }),
  z.strictObject({
    action: z.literal("cancelSchedule"),
    workflow: workflowName,
    id: workflowInstanceId,
  }),
  z.strictObject({
    action: z.literal("sendEvent"),
    workflow: workflowName,
    id: workflowInstanceId,
    event: z.strictObject({ type: workflowEventType, payload: z.json() }),
  }),
]);

export const workflowRequest = request.refine(
  (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= 64 * 1024,
  "Management requests must not exceed 64 KiB",
);

export const workflowQuery = workflowRequest.refine(
  (value) => value.action === "list" || value.action === "status" || value.action === "schedules",
  "Only list, status and schedules are read operations",
);

export const workflowOperation = z.strictObject({
  id: z.uuid(),
  state: z.enum(["queued", "running", "succeeded", "failed"]),
  message: z.string().nullable(),
  result: z.json().nullable(),
});
