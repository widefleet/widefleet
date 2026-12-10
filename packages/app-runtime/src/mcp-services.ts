import { serviceTarget } from "./service-target.ts";
import {
  mcpServiceCall,
  hasAppAccess,
  selectServiceMethods,
  type InputRequest,
  type InputResponse,
  type mcpClaims,
} from "@platform/contracts";
import type { z } from "zod";
import { readAppSkills, readServiceDocumentation } from "./catalog.ts";
import { serviceRoute, type McpCredential } from "./mcp-authorization.ts";
import { appWorker } from "./worker.ts";
import { invokeApp } from "./app-rpc.ts";
import { answeredInput, requestedInput } from "./service-input.ts";
import { callerProps, signAppCaller } from "./app-caller.ts";
import { executionOptions } from "./execution-limits.ts";
import {
  methodTerms,
  rankMethods,
  rankSkills,
  type SearchableMethod,
  type SearchRequest,
} from "./mcp-search.ts";
import {
  callManagement,
  managementService,
  readManagementDocumentation,
} from "./mcp-management.ts";
import { readServiceIndex } from "./service-index.ts";
import { permittedAppSkills } from "./mcp-app-skills.ts";
import type { Skill } from "@modelcontextprotocol/server/ext/skills";
import type { ParentEnvironment } from "./types.ts";

const target = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  hostname: string,
  entrypoint: string,
) => {
  const app = await serviceTarget(
    environment,
    claims.mcp.organizationId,
    claims.mcp.identity,
    hostname,
    entrypoint,
  );

  if (!app) throw new Error("Service is unavailable or not permitted");

  return app;
};

// People without a Widefleet account, and searches while the control plane is
// unreachable, still find app services.
const managementMethods = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  hostname: string,
): Promise<SearchableMethod[]> => {
  const documentation = await readManagementDocumentation(environment, claims).catch(() => null);

  return (
    documentation?.entrypoints.flatMap((entrypoint) =>
      entrypoint.methods.map((method) => ({
        hostname,
        entrypoint: entrypoint.name,
        method: method.name,
        summary: method.summary,
        ...methodTerms(hostname, entrypoint, method),
      })),
    ) ?? []
  );
};

// Skills an app publishes about its methods; a search returns the best few.
const skillResultLimit = 5;

// Apps whose serving artifacts one search reads to confirm its skill results.
const skillHostsChecked = 10;

export const searchMcpMethods = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  request: SearchRequest,
) => {
  const management = await managementService(environment);

  const [{ services, complete }, managed] = await Promise.all([
    readServiceIndex(environment, claims.mcp.organizationId),
    request.hostname === undefined || request.hostname === management.hostname
      ? managementMethods(environment, claims, management.hostname)
      : [],
  ]);

  const permitted: SearchableMethod[] = Object.entries(services).flatMap(([hostname, service]) =>
    hasAppAccess(service.access.groups, claims.mcp.identity.groups)
      ? service.entrypoints.flatMap((entrypoint) =>
          entrypoint.methods.map((method) => ({
            appId: service.appId,
            hostname,
            entrypoint: entrypoint.name,
            method: method.name,
            summary: method.summary,
            nameTerms: method.nameTerms,
            terms: method.terms,
          })),
        )
      : [],
  );

  const page = rankMethods([...permitted, ...managed], request);

  // Skills come with the first page; they are few and found by the same words.
  const skills =
    request.offset === 0
      ? rankSkills(
          Object.entries(services).flatMap(([hostname, service]) =>
            hasAppAccess(service.access.groups, claims.mcp.identity.groups)
              ? service.skills.map((skill) => ({ hostname, ...skill }))
              : [],
          ),
          request,
          Number.POSITIVE_INFINITY,
        )
      : [];

  // The index can trail a failed refresh. Authorize each returned service against
  // its current route; describe and call check it again.
  const hostnames = [
    ...new Set(
      page.methods.flatMap((method) => (method.appId === undefined ? [] : [method.hostname])),
    ),
  ];

  const allowed = new Set(
    (
      await Promise.all(
        hostnames.map(async (hostname) => {
          const route = await serviceRoute(environment, hostname);

          return route &&
            route.organizationId === claims.mcp.organizationId &&
            route.appId === services[hostname]?.appId &&
            hasAppAccess(route.access.groups, claims.mcp.identity.groups)
            ? [hostname]
            : [];
        }),
      )
    ).flat(),
  );

  // Skills come from the artifact each app serves now, which a rollback can change
  // before the index follows. Candidates are checked in rank order until enough
  // still serve, reading a bounded number of apps.
  const verified: { hostname: string; name: string; description: string; uri: string }[] = [];

  // Listing one app's skills without a query returns all of them.
  const limit =
    request.hostname !== undefined && !request.query.trim()
      ? Number.POSITIVE_INFINITY
      : skillResultLimit;

  const checked = new Map<string, Promise<readonly Skill[]>>();

  // Listing one app's skills reads them once from the artifact it serves, which also
  // finds skills the index has not caught up with. Management has no skills.
  const listing =
    request.offset === 0 &&
    request.hostname !== undefined &&
    request.hostname !== management.hostname &&
    !request.query.trim()
      ? ((await permittedAppSkills(environment, claims, request.hostname))?.catalog.entries ?? [])
      : null;

  if (listing)
    for (const skill of listing)
      verified.push({
        hostname: request.hostname ?? "",
        name: skill.frontmatter.name,
        description: skill.frontmatter.description,
        uri: skill.uri,
      });

  const candidates = listing ? [] : skills;

  for (const candidate of candidates) {
    if (verified.length >= limit) break;

    let served = checked.get(candidate.hostname);

    if (!served) {
      if (checked.size >= skillHostsChecked) continue;
      served = permittedAppSkills(environment, claims, candidate.hostname).then(
        (app) => app?.catalog.entries ?? [],
      );
      checked.set(candidate.hostname, served);
    }

    // A skill whose description changed since the index read it may no longer match the query.
    const skill = (await served).find(
      (entry) =>
        entry.frontmatter.name === candidate.name &&
        entry.frontmatter.description === candidate.description,
    );

    if (skill)
      verified.push({
        hostname: candidate.hostname,
        name: candidate.name,
        description: skill.frontmatter.description,
        uri: skill.uri,
      });
  }

  return {
    ...page,
    complete,
    methods: page.methods.flatMap(({ appId, hostname, entrypoint, method, summary }) =>
      appId === undefined
        ? [{ hostname, entrypoint, method, summary }]
        : allowed.has(hostname)
          ? [{ appId, hostname, entrypoint, method, summary }]
          : [],
    ),
    skills: verified,
  };
};

export const describeMcpMethods = async (
  environment: ParentEnvironment,
  claims: z.infer<typeof mcpClaims>,
  hostname: string,
  entrypoint: string,
  request: { methods: string[]; types: string[] },
) => {
  const management = await managementService(environment);

  const app =
    hostname === management.hostname
      ? null
      : await target(environment, claims, hostname, entrypoint);

  const [documentation, skills] = app
    ? await Promise.all([
        readServiceDocumentation(environment, app),
        readAppSkills(environment, app),
      ])
    : [await readManagementDocumentation(environment, claims), null];

  if (!documentation)
    throw new Error(`${hostname} has no API documentation; deploy it with the current CLI`);
  const { selection, unknown } = selectServiceMethods(documentation, entrypoint, request);

  if (unknown.entrypoint)
    throw new Error(
      `${entrypoint} on ${hostname} is not a documented entrypoint. ` +
        "Search with this hostname to list its entrypoints and methods.",
    );

  if (unknown.methods.length)
    throw new Error(
      `${entrypoint} on ${hostname} has no documented method ${unknown.methods.join(", ")}. ` +
        "Search with this hostname and entrypoint to list its methods.",
    );

  if (!selection)
    throw new Error(
      `${hostname} has no documented type ${unknown.types.join(", ")}. ` +
        "Describe a method first; its types, uses and omittedTypes name the documented types.",
    );

  return {
    ...(app && { appId: app.appId }),
    hostname,
    entrypoint,
    documentation: selection.entrypoint,
    types: selection.types,
    omittedTypes: selection.omittedTypes,
    // What the app's own skills explain about using its methods together.
    ...(skills?.skills.length && {
      skills: skills.skills.map(({ name, description }) => ({
        name,
        description,
        uri: `skill://${hostname}/${name}/SKILL.md`,
      })),
    }),
  };
};

const authorizeCall = async (
  environment: ParentEnvironment,
  credential: McpCredential,
  input: z.infer<typeof mcpServiceCall>,
) => {
  // Recheck the published policy on every subcall, including calls from code mode.
  const claims = await credential.verify();
  const management = input.hostname === (await managementService(environment)).hostname;

  if (management && input.entrypoint !== "default")
    throw new Error(
      `${input.entrypoint} on ${input.hostname} is not a documented entrypoint. ` +
        "Search with this hostname to list its entrypoints and methods.",
    );

  const app = management
    ? null
    : await target(environment, claims, input.hostname, input.entrypoint);

  const caller = {
    issuer: claims.mcp.identity.issuer,
    subject: claims.mcp.identity.subject,
    name: claims.mcp.identity.name,
  };

  return { claims, app, caller };
};

/** The agent's run a call belongs to, which shows its questions in the agent's client. */
export type McpCallRun = {
  id: string;
  ask: (
    inputRequests: Record<string, InputRequest>,
  ) => Promise<Record<string, InputResponse> | null>;
  // Programs pause while a question waits anywhere in the run.
  asked: () => Promise<void>;
  answered: () => Promise<void>;
};

/**
 * Calls a service for the agent. A question goes to the person through the agent's client, and
 * the service is called again with their answers; services the call reaches ask the same way.
 */
export const runMcpService = async (
  environment: ParentEnvironment,
  context: ExecutionContext,
  credential: McpCredential,
  input: z.infer<typeof mcpServiceCall>,
  run: McpCallRun,
) => {
  const { claims, app, caller } = await authorizeCall(environment, credential, input);

  const proof = app
    ? await signAppCaller(
        environment.WIDEFLEET_CONTROL_TOKEN,
        app.appId,
        claims.mcp.organizationId,
        caller,
        claims.exp * 1000,
        { run: run.id },
      )
    : undefined;

  const call = async (input_?: ReturnType<typeof answeredInput>) => {
    if (!app)
      return callManagement(
        environment,
        claims,
        input.method,
        input.arguments,
        input_?.inputResponses,
      );

    const worker = appWorker(app, environment, context);

    return invokeApp(
      worker.getEntrypoint(input.entrypoint === "default" ? undefined : input.entrypoint, {
        ...executionOptions(environment.WIDEFLEET_EXECUTION_LIMITS, "service"),
        props: input_
          ? { caller: callerProps(caller), callerApp: null, callerProof: proof, input: input_ }
          : { caller: callerProps(caller), callerApp: null, callerProof: proof },
      }),
      input.method,
      input.arguments,
    );
  };

  let answered: ReturnType<typeof answeredInput> | undefined;
  let cancelled = false;

  for (;;) {
    // The person may have lost access to the app while they answered.
    if (answered && (await authorizeCall(environment, credential, input)).app?.appId !== app?.appId)
      throw new Error("The service is no longer available to answer");

    const value = await call(answered);
    const question = requestedInput(value);

    if (!question) return value;

    if (cancelled) throw new Error("The service asked again after its questions were cancelled");
    const responses = await run.ask(question.inputRequests);

    // Dismissing the question cancels it, so a service cannot reopen it by asking again.
    cancelled =
      responses === null ||
      Object.values(responses).every((response) => response.action === "cancel");
    answered = answeredInput(
      question.inputRequests,
      responses ??
        Object.fromEntries(
          Object.keys(question.inputRequests).map((name) => [name, { action: "cancel" }]),
        ),
      question.requestState,
    );
  }
};
