import * as contract from "@platform/contracts";
import { Result } from "better-result";
import { and, eq, ne, sql } from "drizzle-orm";
import type { z } from "zod";
import { lockAppDescendants, managedApp, readableApp } from "./apps.ts";
import type { Database, DatabaseExecutor } from "./database.ts";
import { InvalidOperation } from "./errors.ts";
import type { Principal } from "./identity.ts";
import type { HostedExecution } from "./deployment-execution.ts";
import { apps, jobs } from "./schema.ts";
import { readOnly, transact, type Transaction } from "./transactions.ts";

// Include legacy descendants too. New previews can only belong to original apps.
const descendants = (appId: string, organizationId: string) => sql`${apps.id} in (
  with recursive previews as (
    select id from app where parent_id = ${appId} and organization_id = ${organizationId}
    union
    select app.id from app join previews on app.parent_id = previews.id where app.organization_id = ${organizationId}
  ) select id from previews
)`;

// A stable order, so saving the same people again keeps the revision.
const sortPeople = (people: z.infer<typeof contract.appAccessPeople>) =>
  people
    .map((person) => ({ person, key: JSON.stringify([person.issuer, person.subject]) }))
    .sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0))
    .map(({ person }) => person);

const status = (app: typeof apps.$inferSelect) =>
  contract.appAccessStatus.parse({
    revision: app.accessRevision,
    groups: app.accessGroups,
    people: app.accessPeople,
    appliedRevision: app.appliedAccessRevision,
    state: app.accessError
      ? "failed"
      : !app.activeDeploymentId
        ? "saved"
        : app.appliedAccessRevision === app.accessRevision
          ? "active"
          : "pending",
    error: app.accessError,
  });

const present = async (
  transaction: DatabaseExecutor,
  principal: Pick<Principal, "id" | "admin" | "application">,
  app: typeof apps.$inferSelect,
) => {
  const previews = app.parentId
    ? []
    : await transaction
        .select()
        .from(apps)
        .where(and(descendants(app.id, app.organizationId), ne(apps.state, "deleting")))
        .orderBy(apps.hostname);

  return contract.appAccessState.parse({
    ...status(app),
    inheritedFrom: app.parentId,
    canManage:
      app.parentId === null && (principal.application.admin || app.ownerId === principal.id),
    previews: previews.map((preview) => ({
      ...status(preview),
      appId: preview.id,
      hostname: preview.hostname,
    })),
  });
};

export const validateAccessChange = async (
  transaction: Transaction,
  principal: Pick<Principal, "id" | "admin" | "application">,
  appId: string,
  input: Pick<z.infer<typeof contract.appAccessUpdate>, "revision">,
) => {
  const access = await managedApp(transaction, principal, appId);

  if (access.isErr()) return access;
  const app = access.value;

  if (app.parentId !== null || (!principal.application.admin && app.ownerId !== principal.id))
    return Result.err(
      new InvalidOperation({
        code: "FORBIDDEN",
        message: "Only the original app's owner or an administrator can change its access rules",
      }),
    );

  if (app.state === "deleting")
    return Result.err(
      new InvalidOperation({ code: "CONFLICT", message: "The app is being deleted" }),
    );

  if (input.revision !== app.accessRevision)
    return Result.err(
      new InvalidOperation({
        code: "CONFLICT",
        message: "Access rules have changed. Reload them before saving again.",
      }),
    );

  return Result.ok(app);
};

export const applyAccessChange = async (
  transaction: Transaction,
  principal: Pick<Principal, "id" | "admin" | "application">,
  appId: string,
  input: z.infer<typeof contract.appAccessUpdate>,
  enqueue = true,
) => {
  const access = await validateAccessChange(transaction, principal, appId, input);

  if (access.isErr()) return access;
  const app = access.value;
  const groups = contract.appAccessGroups.parse(input.groups).sort();
  const current = contract.appAccessGroups.parse(app.accessGroups).sort();
  const named = sortPeople(contract.appAccessPeople.parse(app.accessPeople));
  const people = input.people ? sortPeople(input.people) : named;

  const changed = JSON.stringify([groups, people]) !== JSON.stringify([current, named]);
  const revision = app.accessRevision + Number(changed);

  const [updated] = await transaction
    .update(apps)
    .set({
      accessGroups: groups,
      accessPeople: people,
      accessRevision: revision,
      accessError: null,
    })
    .where(eq(apps.id, app.id))
    .returning();

  if (!updated) throw new Error("Access update returned no app");

  // Materialize inheritance atomically. Creation locks the parent before
  // copying these values, so a concurrent preview cannot miss an update.
  await lockAppDescendants(transaction, app);

  const previews = await transaction
    .update(apps)
    .set({
      accessGroups: groups,
      accessPeople: people,
      accessRevision: revision,
      accessError: null,
    })
    .where(and(descendants(app.id, app.organizationId), ne(apps.state, "deleting")))
    .returning();

  for (const target of enqueue ? [updated, ...previews] : []) {
    if (!changed && target.appliedAccessRevision === revision) continue;
    await transaction.insert(jobs).values({
      id: crypto.randomUUID(),
      appId: target.id,
      organizationId: target.organizationId,
      kind: "configure",
    });
  }

  return Result.ok(await present(transaction, principal, updated));
};

export const createAppAccessService = (
  database: Database,
  // The issuer the organization's apps sign people in with now, or null while it is unknown.
  signInIssuer: (organizationId: string) => Promise<string | null>,
  execution?: HostedExecution,
) => ({
  signInIssuer,
  read: (principal: Pick<Principal, "id" | "admin" | "application">, appId: string) =>
    readOnly(database, async (transaction) => {
      const access = await readableApp(transaction, principal, appId);

      if (access.isErr()) return access;

      return Result.ok(await present(transaction, principal, access.value));
    }),
  change: (
    principal: Pick<Principal, "id" | "admin" | "application">,
    appId: string,
    input: z.infer<typeof contract.appAccessChange>,
  ) =>
    Result.gen(async function* () {
      const update = yield* Result.await(
        nameUnder(input, () => signInIssuer(principal.application.organizationId)),
      );

      return Result.ok(
        yield* Result.await(
          execution
            ? execution.access(principal, appId, update)
            : transact(database, (transaction) =>
                applyAccessChange(transaction, principal, appId, update),
              ),
        ),
      );
    }),
});

// Names each person the change adds without an issuer under the organization's app sign-in.
const nameUnder = async (
  input: z.infer<typeof contract.appAccessChange>,
  signInIssuer: () => Promise<string | null>,
) => {
  const issuer = input.people?.some((person) => person.issuer === undefined)
    ? await signInIssuer()
    : undefined;

  if (issuer === null)
    return Result.err(
      new InvalidOperation({
        code: "CONFLICT",
        message: "The organization's sign-in configuration is unavailable. Try again later.",
      }),
    );

  const update = contract.appAccessUpdate.safeParse({
    ...input,
    people: input.people?.map((person) => ({ ...person, issuer: person.issuer ?? issuer })),
  });

  return update.success
    ? Result.ok(update.data)
    : Result.err(
        new InvalidOperation({
          code: "BAD_REQUEST",
          message: update.error.issues[0]?.message ?? "Invalid access rule",
        }),
      );
};
