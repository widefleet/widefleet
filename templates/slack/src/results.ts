import type { ApprovalQuestion } from "./approval.ts";
import type { JsonValue } from "./selection.ts";

/** Why a call could not use the user's Slack account. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "setup_required"; missing: string[]; connectUrl: string }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "permission_required"; connectUrl: string }
  | { status: "refresh_failed" }
  | { status: "rate_limited"; retryAfter: string | null };

/**
 * An error Slack reported for a call, such as a channel the person is not in.
 * Slack answers `ok: false` with an error code.
 */
export interface SlackError {
  /** Slack's error code, such as `channel_not_found`, `not_in_channel` or `invalid_arguments`. */
  error: string;
  /** For `missing_scope`, the scope the method needs and the scopes the token has. */
  needed: string | null;
  provided: string | null;
  /** Slack's other fields of the answer, such as `response_metadata.messages` explaining invalid arguments. */
  details: Record<string, JsonValue>;
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a Slack method: the data, a question, or why there is no data. */
export type SlackResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T }
      | { status: "slack_error"; error: SlackError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
