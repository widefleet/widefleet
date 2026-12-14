import { requireOrganizationAvailability } from "./availability.ts";
import { executionOptions } from "./execution-limits.ts";
import { WorkerEntrypoint } from "cloudflare:workers";
import { userConnectionEntrypoint, type publishedCapability } from "@platform/contracts";
import { z } from "zod";
import { readApp } from "./catalog.ts";
import { appWorker } from "./worker.ts";
import { invokeApp, type AppValue } from "./app-rpc.ts";
import type { ParentEnvironment } from "./types.ts";
import { callerAppProps, callerProps, readAppCaller, signAppCaller } from "./app-caller.ts";
import { answeredInput, requestedInput } from "./service-input.ts";
import { askPerson } from "./app-questions.ts";
import { askMcpRun } from "./mcp-runs.ts";

// A result that links to a page, keeping its other fields.
const linked = z.looseObject({ connectUrl: z.url() });

/**
 * Where a connector links to its own host, the calling app gets its own link instead: the person
 * opens it on the app's host, and the connector decides what they see, then they return to the app.
 */
const connectInApp = (value: AppValue, connector: string | undefined, app: string | undefined) => {
  const result = linked.safeParse(value);

  return connector &&
    app &&
    result.success &&
    new URL(result.data.connectUrl).origin === new URL(connector).origin
    ? { ...result.data, connectUrl: app }
    : value;
};

// Stops calls that loop through connected apps.
const maxDepth = 8;

// Props are supplied only by the trusted loader, never by calling app code.
export class AppService extends WorkerEntrypoint<
  ParentEnvironment,
  z.infer<typeof publishedCapability> & {
    sourceAppId: string;
    sourceOrigin: string;
    connectUrl?: string;
    // Connected-app calls before this one in the chain.
    depth: number;
  }
> {
  async #assertion(proof?: string) {
    const { organizationId, sourceAppId } = this.ctx.props;

    if (proof === undefined) return null;

    const assertion = await readAppCaller(
      this.env.WIDEFLEET_CONTROL_TOKEN,
      sourceAppId,
      organizationId,
      proof,
    );

    if (assertion.expiresAt > Date.now()) return assertion;

    // A Workflow's day with its starter ended: its later calls run without a person.
    if (assertion.workflow) return null;
    throw new Error("App caller is expired or belongs to another app");
  }

  async #target(
    assertion: Awaited<ReturnType<typeof readAppCaller>> | null,
    input?: ReturnType<typeof answeredInput>,
  ) {
    const {
      app: appId,
      hostname,
      organizationId,
      entrypoint,
      sourceAppId,
      sourceOrigin,
      depth,
    } = this.ctx.props;

    if (depth >= maxDepth)
      throw new Error(`App calls through connected apps are nested more than ${maxDepth} deep`);

    await requireOrganizationAvailability(this.env, organizationId);
    const app = await readApp(this.env, `hosts/${hostname}.json`, { appId, organizationId });

    if (!app || app.appId !== appId || app.organizationId !== organizationId)
      throw new Error("App service is not available");

    // Only Widefleet manages a person's connection, which decides where they return to.
    if (entrypoint === userConnectionEntrypoint || !app.metadata.entrypoints?.includes(entrypoint))
      throw new Error("App service entrypoint is not available");

    const worker = appWorker(app, this.env, this.ctx, depth + 1);

    const props = {
      caller: assertion ? callerProps(assertion.caller) : null,
      // The app whose binding made this call; the loader sets it, so calling code cannot choose it.
      callerApp: callerAppProps(sourceAppId, sourceOrigin),
      // Each hop has a new audience, but never extends the original login delegation.
      callerProof: assertion
        ? await signAppCaller(
            this.env.WIDEFLEET_CONTROL_TOKEN,
            appId,
            organizationId,
            assertion.caller,
            assertion.expiresAt,
            { run: assertion.run, workflow: assertion.workflow },
          )
        : undefined,
    };

    const target = worker.getEntrypoint(entrypoint === "default" ? undefined : entrypoint, {
      ...executionOptions(this.env.WIDEFLEET_EXECUTION_LIMITS, "service"),
      props: input ? { ...props, input } : props,
    });

    // Only a connector can serve the app's link that connects the person's account.
    const connector = app.metadata.entrypoints?.includes(userConnectionEntrypoint)
      ? (app.origin ?? `https://${app.hostname}`)
      : undefined;

    return { target, connector };
  }

  async invoke(method: string, args: AppValue[], proof?: string) {
    const { sourceAppId } = this.ctx.props;
    let assertion = await this.#assertion(proof);
    let input: ReturnType<typeof answeredInput> | undefined;
    let cancelled = false;

    for (;;) {
      // An answer that arrives after a Workflow's day with its starter calls without a person.
      if (assertion?.workflow && assertion.expiresAt <= Date.now()) assertion = null;

      const { target, connector } = await this.#target(assertion, input);
      const value = await invokeApp(target, method, args);
      const question = requestedInput(value);

      if (!question) return connectInApp(value, connector, this.ctx.props.connectUrl);

      if (cancelled) throw new Error("The app API asked again after its questions were cancelled");

      // Questions are for the person, never for the calling app: Widefleet asks them where the
      // person started the call, in their agent's client or on their open pages of that app,
      // and calls the method again with their answers. Without a person or an answer in time,
      // the method learns the questions were cancelled and returns its own result for that.
      const responses = !assertion
        ? null
        : assertion.run
          ? await askMcpRun(this.env, assertion.run, question.inputRequests, assertion.expiresAt)
          : await askPerson(
              this.env,
              sourceAppId,
              assertion.caller,
              question.inputRequests,
              assertion.expiresAt,
            );

      // A Workflow acting for its starter learns that nobody answered, not that they declined.
      if (responses === null && assertion?.workflow) return { status: "approval_required" };

      // Dismissing the dialog cancels as well, so a method cannot reopen it by asking again.
      cancelled =
        responses === null ||
        Object.values(responses).every((response) => response.action === "cancel");
      input = answeredInput(
        question.inputRequests,
        responses ??
          Object.fromEntries(
            Object.keys(question.inputRequests).map((name) => [name, { action: "cancel" }]),
          ),
        question.requestState,
      );
    }
  }

  override async fetch(request: Request) {
    const proof = request.headers.get("x-widefleet-app-caller") ?? undefined;
    const headers = new Headers(request.headers);
    headers.delete("x-widefleet-app-caller");

    // HTTP caller headers from a consumer are not an authentication mechanism.
    // Services read the verified principal from ctx.props.caller, just like RPC.
    // Origin and Fetch Metadata describe a browser's request: a consuming app
    // must not present its call as a form the user sent from the service's page.
    for (const name of request.headers.keys())
      if (name.startsWith("x-auth-request-") || name === "origin" || name.startsWith("sec-fetch-"))
        headers.delete(name);

    return (await this.#target(await this.#assertion(proof))).target.fetch(
      new Request(request, { headers }),
      {
        signal: request.signal,
      },
    );
  }
}
