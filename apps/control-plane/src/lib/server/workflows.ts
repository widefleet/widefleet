import { isDeepStrictEqual } from "node:util";
import { cloudflareAppOperation } from "./cloudflare-app-operation-command.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { requireAgentExecution } from "./organization-runtime.ts";
import { managedApp, readableApp } from "./apps.ts";
import type { Database } from "./database.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import { artifacts, deployments, jobs, cloudflareOperations } from "./schema.ts";
import { readOnly, transact } from "./transactions.ts";

const present = (job: Pick<typeof jobs.$inferSelect, "id" | "state" | "result">) => {
  const result = job.result === null ? null : contract.jobResult.parse(job.result);

  return contract.workflowOperation.parse({
    id: job.id,
    state: job.state,
    message: result?.message ?? null,
    result: result?.workflow ?? null,
  });
};

export const createWorkflowService = (database: Database, execution?: HostedExecution) => ({
  definitions: (principal: Principal, appId: string) =>
    readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;

      const [active] = access.value.activeDeploymentId
        ? await transaction
            .select({ metadata: artifacts.metadata, graphs: artifacts.workflowGraphs })
            .from(deployments)
            .innerJoin(artifacts, eq(artifacts.id, deployments.artifactId))
            .where(
              and(eq(deployments.id, access.value.activeDeploymentId), eq(artifacts.appId, appId)),
            )
        : [];

      if (!active) return Result.ok([]);

      const metadata = contract.workerMetadata.parse(active.metadata);
      const definitions = metadata.bindings.filter((binding) => binding.type === "workflow");

      if (!definitions.length) return Result.ok([]);

      const diagrams = contract.workflowGraphs.safeParse(active.graphs).data?.workflows;

      return Result.ok(
        definitions.map((definition) => {
          const diagram = diagrams?.find((item) => item.class_name === definition.class_name);

          return {
            ...definition,
            ...(diagram && { graph: diagram.nodes }),
            ...(diagram?.partial && { graphPartial: true as const }),
          };
        }),
      );
    }),
  create: async (
    principal: Principal,
    appId: string,
    requestId: string,
    input: z.infer<typeof contract.workflowRequest>,
  ) => {
    let accepted = false;

    const prepared = await transact(database, async (transaction) => {
      const access = await managedApp(transaction, principal, appId);

      if (access.isErr()) return access;

      if (!execution)
        await requireAgentExecution(
          transaction,
          access.value.organizationId,
          "App workflow operations",
        );
      const request = contract.workflowRequest.parse(input);
      const [existing] = await transaction.select().from(jobs).where(eq(jobs.id, requestId));

      if (existing) {
        if (
          existing.appId !== appId ||
          existing.kind !== "workflows" ||
          JSON.stringify(contract.workflowRequest.parse(existing.workflow)) !==
            JSON.stringify(request)
        )
          return Result.err(
            new InvalidOperation({
              code: "CONFLICT",
              message: "This request ID already refers to another operation",
            }),
          );

        return Result.ok(present(existing));
      }

      if (execution) {
        const [history] = await transaction
          .select()
          .from(cloudflareOperations)
          .where(eq(cloudflareOperations.id, requestId));

        if (history) {
          const command = cloudflareAppOperation.safeParse(history.command);

          if (
            !command.success ||
            command.data.appId !== appId ||
            command.data.kind !== "workflows" ||
            !isDeepStrictEqual(command.data.request, request)
          )
            return Result.err(
              new InvalidOperation({
                code: "CONFLICT",
                message: "This request ID already refers to another operation",
              }),
            );
          accepted = true;

          return Result.ok(
            contract.workflowOperation.parse({
              id: requestId,
              state: "queued",
              message: null,
              result: null,
            }),
          );
        }
      }

      if (access.value.state === "deleting" || !access.value.activeDeploymentId)
        return Result.err(
          new InvalidOperation({
            code: "CONFLICT",
            message: "The app must be published and not being deleted",
          }),
        );

      if (execution)
        return Result.ok(
          contract.workflowOperation.parse({
            id: requestId,
            state: "queued",
            message: null,
            result: null,
          }),
        );

      const [created] = await transaction
        .insert(jobs)
        .values({
          id: requestId,
          organizationId: access.value.organizationId,
          appId,
          kind: "workflows",
          workflow: request,
        })
        .onConflictDoNothing()
        .returning();

      if (!created)
        return Result.err(
          new InvalidOperation({
            code: "CONFLICT",
            message: "This request ID already refers to another operation",
          }),
        );

      return Result.ok(present(created));
    });

    if (prepared.isErr() || !execution) return prepared;

    if (accepted) return execution.operations.readWorkflow(principal, appId, requestId);

    return execution.operations.workflow(principal, appId, requestId, input);
  },
  read: (principal: Principal, appId: string, jobId: string) =>
    execution
      ? execution.operations.readWorkflow(principal, appId, jobId)
      : readOnly(database, async (transaction) => {
          const access = await readableApp(transaction, principal, appId);

          if (access.isErr()) return access;

          const [job] = await transaction
            .select()
            .from(jobs)
            .where(and(eq(jobs.id, jobId), eq(jobs.appId, appId), eq(jobs.kind, "workflows")));

          if (!job)
            return Result.err(
              new InvalidOperation({ code: "NOT_FOUND", message: "Workflow operation not found" }),
            );

          return Result.ok(present(job));
        }),
});
