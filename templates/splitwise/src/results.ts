import type { ApprovalQuestion } from "./approval.ts";
import type { JsonValue } from "./selection.ts";

/** Why a call could not use the user's Splitwise account. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "setup_required"; missing: string[]; connectUrl: string }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "refresh_failed" }
  | { status: "rate_limited"; retryAfter: string | null };

/**
 * An error Splitwise reported for a request, such as an unknown expense or
 * invalid input. `body` is the JSON Splitwise sent, such as
 * `{ "errors": { "base": ["…"] } }`. Splitwise answers some failed changes
 * with HTTP 200 and `success: false` or a non-empty `errors`; they are errors
 * here too, with status 200 and the whole answer, which may hold what did
 * succeed, such as the friends `createFriends` added.
 */
export interface SplitwiseError {
  /** The HTTP status Splitwise answered with, such as 400, 404 or 200. */
  status: number;
  body: JsonValue | null;
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a Splitwise method: the data, a question, or why there is no data. */
export type SplitwiseResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T }
      | { status: "splitwise_error"; error: SplitwiseError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
