import { z } from "zod";
import { approvalAnswer, approvals, asks, changeQuestion, type Change } from "./approval.ts";
import { accountConnection } from "./connection.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { type Arguments, boundedJson, definedJson, maximumResponseBytes } from "./input.ts";
import { restRequest } from "./rest.ts";
import type { SlackResult } from "./results.ts";
import { base, operations } from "./schema.ts";

/** Props of a call, with the user's answer when Widefleet calls again after a question. */
export type SlackProperties = Properties & { input?: z.input<typeof approvalAnswer> };

// Slack answers every call with `ok`, and failures with an error code.
const slackAnswer = z.looseObject({
  ok: z.boolean(),
  error: z.string().optional(),
  needed: z.string().optional(),
  provided: z.string().optional(),
});

// Errors that mean the saved token no longer works: the person revoked it, it
// expired, or their account was deactivated.
const reconnecting = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

/**
 * Asks the user first when their approval level says so for a change. Returns
 * the result to answer with instead of running, or null to run it.
 */
export const approve = async (
  environment: Environment,
  properties: SlackProperties,
  name: string,
  change: Change,
  input: Arguments,
): Promise<SlackResult<never> | null> => {
  // A question only helps a user who can run the change afterwards.
  const status = await accountConnection(environment, properties).status();

  if (status.status !== "connected") return status;
  const id = await callerId(caller.parse(properties.caller));

  if (!asks(await approvals(environment.DB, id).level(), change)) return null;
  const approval = approvalAnswer.parse(properties.input)?.inputResponses.approve;

  // The question shows the input as Slack receives it.
  if (!approval) return changeQuestion("Slack", name, change, definedJson.parse(input));

  return approval.action === "accept" ? null : { status: "declined" };
};

/** The result of Slack's answer to a call: its data, or why there is none. */
export const answer = async <T>(
  environment: Environment,
  response: Response,
): Promise<SlackResult<T>> => {
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  // Slack limits each method per workspace and names the wait.
  if (response.status === 429)
    return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };

  const read = await boundedJson(response);

  if (read.status === "too_large")
    return { status: "too_large", maximumBytes: maximumResponseBytes } as const;
  const parsed = slackAnswer.safeParse(read.body);

  // Slack answers its errors with HTTP 200 and `ok: false`; an answer without
  // `ok` is an outage, not an answer about the call.
  if (!parsed.success) throw new Error(`Slack request failed (HTTP ${response.status})`);
  const { ok, error = "unknown_error", needed, provided, ...details } = parsed.data;

  if (ok)
    // SAFETY: Slack answered with the result this method describes, which its
    // generated signature types as T.
    return { status: "connected", data: read.body as T };

  if (reconnecting.has(error)) return { status: "reconnect_required", connectUrl };

  // The token lacks a scope the method needs; reconnecting grants it once the
  // organization's Slack app lists it.
  if (error === "missing_scope") return { status: "permission_required", connectUrl };

  return {
    status: "slack_error",
    error: {
      error,
      needed: needed ?? null,
      provided: provided ?? null,
      details: z.record(z.string(), definedJson).parse(details),
    },
  };
};

/**
 * Runs one Slack method for the current user. The request is checked against
 * the method's arguments before anything is asked or sent. A change asks the
 * user first when their approval level says so, and runs only after approval.
 */
export const run = async <T>(
  environment: Environment,
  properties: SlackProperties,
  method: keyof typeof operations,
  input: Arguments,
): Promise<SlackResult<T>> => {
  const operation = operations[method];
  const request = restRequest(base, method, operation, input);

  if (operation.change) {
    const asked = await approve(environment, properties, method, operation.change, input);

    if (asked) return asked;
  }

  const sent = await accountConnection(environment, properties).send(request.url, request.init);

  if (sent.status !== "connected") return sent;

  return answer<T>(environment, sent.response);
};
