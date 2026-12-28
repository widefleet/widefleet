import type { z } from "zod";
import { approvalAnswer, approvals, asks, changeQuestion } from "./approval.ts";
import { keyConnection } from "./connection.ts";
import { binaryContent } from "./content.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { type Arguments, boundedJson, definedJson, maximumResponseBytes } from "./input.ts";
import { restRequest } from "./rest.ts";
import type { LexwareResult } from "./results.ts";
import { base, operations } from "./schema.ts";

/** Props of a call, with the user's answer when Widefleet calls again after a question. */
export type LexwareProperties = Properties & { input?: z.input<typeof approvalAnswer> };

/**
 * Runs one Lexware operation for the current user. The request is checked
 * against the operation's parameters before anything is asked or sent. A change
 * asks the user first when their approval level says so, and runs only after
 * approval.
 */
export const run = async <T>(
  environment: Environment,
  properties: LexwareProperties,
  method: keyof typeof operations,
  input: Arguments,
): Promise<LexwareResult<T>> => {
  const operation = operations[method];
  const request = restRequest(base, method, operation, input);
  const connection = keyConnection(environment, properties);
  const connectUrl = environment.WIDEFLEET_ORIGIN;

  if (operation.change) {
    // A question only helps a user who can run the change afterwards.
    const status = await connection.status();

    if (status.status !== "connected") return status;
    const id = await callerId(caller.parse(properties.caller));

    // A finalized sales voucher enters the books and cannot be deleted, so it
    // asks as changes do, although it is new. Any value but false is sent as a
    // parameter Lexware may read as true, so it asks too.
    const finalize = input["finalize"];
    const asked = finalize === undefined || finalize === false ? operation.change : "update";

    if (asks(await approvals(environment.DB, id).level(), asked)) {
      const approval = approvalAnswer.parse(properties.input)?.inputResponses.approve;

      // The question shows the input as Lexware receives it.
      if (!approval)
        return changeQuestion("Lexware", method, operation.change, definedJson.parse(input));

      if (approval.action !== "accept") return { status: "declined" };
    }
  }

  const sent = await connection.send(request.url, request.init);

  if (sent.status !== "connected") return sent;
  const { response } = sent;

  // A key Lexware no longer accepts, or one whose scopes leave out this call.
  if (response.status === 401) {
    await response.body?.cancel();

    return { status: "reconnect_required", connectUrl };
  }

  if (response.status === 403) {
    await response.body?.cancel();

    return { status: "permission_required", connectUrl };
  }

  if (response.status === 429) {
    await response.body?.cancel();

    return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };
  }

  const tooLarge = { status: "too_large", maximumBytes: maximumResponseBytes } as const;

  // Voucher documents are PDF, XML or image files.
  if (operation.response === "binary" && response.ok) {
    const content = await binaryContent(response);

    // SAFETY: the generated signature types binary results as BinaryContent.
    return content ? { status: "connected", data: content as T } : tooLarge;
  }

  const read = await boundedJson(response);

  if (read.status === "too_large") return tooLarge;

  if (response.ok)
    // SAFETY: Lexware answered with the result this operation describes, which
    // its generated signature types as T.
    return { status: "connected", data: (operation.response === "json" ? read.body : null) as T };

  // Lexware's own errors, also its 5xx ones, are returned: a timed-out request
  // may have been processed, which only the person can check.
  return { status: "lexware_error", error: { status: response.status, body: read.body } };
};
