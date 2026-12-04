import { z } from "zod";
import { approvalAnswer, approvals, asks, changeQuestion } from "./approval.ts";
import { tokenConnection } from "./connection.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { type Arguments, boundedJson, definedJson, maximumResponseBytes } from "./input.ts";
import { restRequest } from "./rest.ts";
import type { SevdeskResult } from "./results.ts";
import { base, operations } from "./schema.ts";

/** Props of a call, with the user's answer when Widefleet calls again after a question. */
export type SevdeskProperties = Properties & { input?: z.input<typeof approvalAnswer> };

// sevdesk names what went wrong in `error.message`, or in `message` for some
// validation errors.
const sevdeskMessage = z.union([
  z.object({ error: z.object({ message: z.string() }) }).transform(({ error }) => error.message),
  z.object({ message: z.string() }).transform(({ message }) => message),
]);

/**
 * Runs one sevdesk operation for the current user. The request is checked
 * against the operation's parameters before anything is asked or sent. A change
 * asks the user first when their approval level says so, and runs only after
 * approval.
 */
export const run = async <T>(
  environment: Environment,
  properties: SevdeskProperties,
  method: keyof typeof operations,
  input: Arguments,
): Promise<SevdeskResult<T>> => {
  const operation = operations[method];
  const request = restRequest(base, method, operation, input);
  const connection = tokenConnection(environment, properties);

  if (operation.change) {
    // A question only helps a user who can run the change afterwards.
    const status = await connection.status();

    if (status.status !== "connected") return status;
    const id = await callerId(caller.parse(properties.caller));

    if (asks(await approvals(environment.DB, id).level(), operation.change)) {
      const approval = approvalAnswer.parse(properties.input)?.inputResponses.approve;

      // The question shows the input as sevdesk receives it.
      if (!approval)
        return changeQuestion("sevdesk", method, operation.change, definedJson.parse(input));

      if (approval.action !== "accept") return { status: "declined" };
    }
  }

  const sent = await connection.send(request.url, request.init);

  if (sent.status !== "connected") return sent;
  const { response } = sent;

  if (response.status === 429)
    return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };

  const read = await boundedJson(response);

  if (read.status === "too_large")
    return { status: "too_large", maximumBytes: maximumResponseBytes } as const;
  const { body } = read;

  if (response.ok)
    // SAFETY: sevdesk answered with the result this operation describes, which its
    // generated signature types as T.
    return { status: "connected", data: (operation.response === "json" ? body : null) as T };

  const message = sevdeskMessage.safeParse(body);

  return {
    status: "sevdesk_error",
    error: {
      status: response.status,
      message: message.success ? message.data : null,
      body: body ?? null,
    },
  };
};
