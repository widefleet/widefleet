import { z } from "zod";
import { approvalAnswer, approvals, asks, changeQuestion } from "./approval.ts";
import { accountConnection } from "./connection.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { type Arguments, boundedJson, definedJson, maximumResponseBytes } from "./input.ts";
import { restRequest } from "./rest.ts";
import type { HubSpotResult } from "./results.ts";
import { base, operations } from "./schema.ts";

/** Props of a call, with the user's answer when Widefleet calls again after a question. */
export type HubSpotProperties = Properties & { input?: z.input<typeof approvalAnswer> };

// HubSpot's error answer, whose fields may each be missing.
const hubspotError = z.object({
  message: z.string().optional(),
  category: z.string().optional(),
  subCategory: z.string().optional(),
  correlationId: z.string().optional(),
  errors: z
    .array(
      z.object({
        message: z.string().optional(),
        code: z.string().optional(),
        in: z.string().optional(),
        subCategory: z.string().optional(),
        context: z.record(z.string(), z.array(z.string())).optional(),
      }),
    )
    .optional(),
  context: z.record(z.string(), z.array(z.string())).optional(),
});

const rateLimit = z.object({ policyName: z.string() });

/**
 * Runs one HubSpot operation for the current user. The request is checked
 * against the operation's parameters before anything is asked or sent. A change
 * asks the user first when their approval level says so, and runs only after
 * approval.
 */
export const run = async <T>(
  environment: Environment,
  properties: HubSpotProperties,
  method: keyof typeof operations,
  input: Arguments,
): Promise<HubSpotResult<T>> => {
  const operation = operations[method];
  const request = restRequest(base, method, operation, input);
  const connection = accountConnection(environment, properties);

  if (operation.change) {
    // A question only helps a user who can run the change afterwards.
    const status = await connection.status();

    if (status.status !== "connected") return status;
    const id = await callerId(caller.parse(properties.caller));

    if (asks(await approvals(environment.DB, id).level(), operation.change)) {
      const answer = approvalAnswer.parse(properties.input)?.inputResponses.approve;

      // The question shows the input as HubSpot receives it.
      if (!answer)
        return changeQuestion("HubSpot", method, operation.change, definedJson.parse(input));

      if (answer.action !== "accept") return { status: "declined" };
    }
  }

  const sent = await connection.send(request.url, request.init);

  if (sent.status !== "connected") return sent;
  const { response } = sent;
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  if (response.status === 401) return { status: "reconnect_required", connectUrl };

  const tooLarge = { status: "too_large", maximumBytes: maximumResponseBytes } as const;

  const read = await boundedJson(response);

  if (read.status === "too_large") return tooLarge;
  const { body } = read;

  // HubSpot answers 429 when the app's rolling ten-second limit for the account,
  // or the account's daily limit, is reached, and names the limit.
  if (response.status === 429)
    return {
      status: "rate_limited",
      retryAfter: response.headers.get("retry-after"),
      policyName: rateLimit.safeParse(body).data?.policyName ?? null,
    };

  if (response.ok)
    // SAFETY: HubSpot answered with the result this operation describes, which its
    // generated signature types as T.
    return { status: "connected", data: (operation.response === "json" ? body : null) as T };

  // HubSpot answers a record that does not exist with an HTML page, not its JSON error.
  if (body === null && response.status >= 400 && response.status < 500)
    return { status: "hubspot_error", error: { status: response.status } };

  const error = hubspotError.safeParse(body);

  if (!error.success) throw new Error(`HubSpot request failed (HTTP ${response.status})`);

  return { status: "hubspot_error", error: { ...error.data, status: response.status } };
};
