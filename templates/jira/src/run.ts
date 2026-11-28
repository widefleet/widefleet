import { z } from "zod";
import { approvalAnswer, approvals, asks, changeQuestion } from "./approval.ts";
import { accountConnection } from "./connection.ts";
import { binaryContent } from "./content.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { type Arguments, boundedJson, definedJson, maximumResponseBytes } from "./input.ts";
import { restRequest } from "./rest.ts";
import type { JiraResult } from "./results.ts";
import { base, operations } from "./schema.ts";

/** Props of a call, with the user's answer when Widefleet calls again after a question. */
export type JiraProperties = Properties & { input?: z.input<typeof approvalAnswer> };

// Jira's errors list messages for the request and for each field, such as a
// required field left out. Atlassian's gateway answers with a code and a message.
const jiraError = z.union([
  z
    .object({
      errorMessages: z.array(z.string()).optional(),
      errors: z.record(z.string(), z.json()).optional(),
      warningMessages: z.array(z.string()).optional(),
    })
    .refine((error) => error.errorMessages !== undefined || error.errors !== undefined),
  z.object({ message: z.string() }),
]);

// The headers Jira answers with that carry results: a created or moved
// resource's address, such as an asynchronous task's.
const answerHeaders = ["Location"];

const headersOf = (response: Response) => {
  const present = answerHeaders.flatMap((name) => {
    const value = response.headers.get(name);

    return value === null ? [] : [[name, value] as const];
  });

  return present.length ? { headers: Object.fromEntries(present) } : {};
};

/**
 * Runs one Jira operation for the current user. The request is checked
 * against the operation's parameters before anything is asked or sent. A change
 * asks the user first when their approval level says so, and runs only after
 * approval.
 */
export const run = async <T>(
  environment: Environment,
  properties: JiraProperties,
  method: keyof typeof operations,
  input: Arguments,
): Promise<JiraResult<T>> => {
  const operation = operations[method];
  const request = restRequest(base, method, operation, input);

  // Jira protects uploads from cross-site requests unless they say they are not one.
  if (operation.body === "multipart" || operation.body === "file") {
    const headers = new Headers(request.init.headers);
    headers.set("x-atlassian-token", "no-check");
    request.init.headers = headers;
  }

  const connection = accountConnection(environment, properties);

  if (operation.change) {
    // A question only helps a user who can run the change afterwards.
    const status = await connection.status();

    if (status.status !== "connected") return status;
    const id = await callerId(caller.parse(properties.caller));

    if (asks(await approvals(environment.DB, id).level(), operation.change)) {
      const approval = approvalAnswer.parse(properties.input)?.inputResponses.approve;

      // The question shows the input as Jira receives it.
      if (!approval)
        return changeQuestion("Jira", method, operation.change, definedJson.parse(input));

      if (approval.action !== "accept") return { status: "declined" };
    }
  }

  const sent = await connection.send(request.url, request.init);

  if (sent.status !== "connected") return sent;
  const { response } = sent;
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  if (response.status === 401) return { status: "reconnect_required", connectUrl };

  // Jira limits requests per user and site with 429, naming the wait.
  if (response.status === 429)
    return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };

  const tooLarge = { status: "too_large", maximumBytes: maximumResponseBytes } as const;

  // A download answers the file, or with `redirect` its temporary address.
  if (operation.response === "binary" && (response.ok || response.status === 303)) {
    const content = await binaryContent(response);

    // SAFETY: the generated signature types binary results as BinaryContent.
    return content ? { status: "connected", data: content as T } : tooLarge;
  }

  const read = await boundedJson(response);

  if (read.status === "too_large") return tooLarge;
  const { body } = read;

  // An operation that starts a task answers 303 See Other with the task and
  // its address.
  if (response.ok || response.status === 303)
    // SAFETY: Jira answered with the result this operation describes, which its
    // generated signature types as T.
    return {
      status: "connected",
      data: (operation.response === "json" ? body : null) as T,
      ...headersOf(response),
    };

  const error = jiraError.safeParse(body);

  if (!error.success) {
    // Widefleet answers a destination the app may not reach with a plain 403.
    if (response.status === 403)
      return { status: "network_required", origin: new URL(request.url).origin };

    throw new Error(`Jira request failed (HTTP ${response.status})`);
  }

  const answer = error.data;

  return {
    status: "jira_error",
    error: {
      status: response.status,
      errorMessages:
        "errorMessages" in answer
          ? (answer.errorMessages ?? [])
          : "message" in answer
            ? [answer.message]
            : [],
      errors: "errors" in answer ? (answer.errors ?? {}) : {},
      warningMessages: "warningMessages" in answer ? (answer.warningMessages ?? []) : [],
    },
  };
};
