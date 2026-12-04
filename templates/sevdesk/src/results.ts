import type { ApprovalQuestion } from "./approval.ts";
import type { JsonValue } from "./selection.ts";

/** Why a call could not use the user's sevdesk account. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "rate_limited"; retryAfter: string | null };

/** An error sevdesk answered a request with, such as a validation error for an invoice. */
export interface SevdeskError {
  /** The HTTP status sevdesk answered with, such as 400, 403, 404 or 422. */
  status: number;
  /** sevdesk's message, when it sent one. */
  message: string | null;
  /** The JSON sevdesk sent with the error, or null when it sent none. */
  body: JsonValue | null;
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a sevdesk method: the data, a question, or why there is no data. */
export type SevdeskResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T }
      | { status: "sevdesk_error"; error: SevdeskError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
