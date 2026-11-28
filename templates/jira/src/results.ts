import type { ApprovalQuestion } from "./approval.ts";
import type { JsonValue } from "./selection.ts";

/** Why a call could not use the user's Atlassian account. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "setup_required"; missing: string[]; connectUrl: string }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "refresh_failed" }
  | { status: "rate_limited"; retryAfter: string | null }
  | { status: "network_required"; origin: string };

/** An error Jira reported for a request, such as an issue the person may not see. */
export interface JiraError {
  /** The HTTP status Jira answered with, such as 400, 403 or 404. */
  status: number;
  /** Jira's messages about the request as a whole. */
  errorMessages: string[];
  /** Jira's messages about single fields or parameters, by their name. */
  errors: Record<string, JsonValue>;
  warningMessages: string[];
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a Jira method: the data, a question, or why there is no data. */
export type JiraResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T; headers?: Record<string, string> }
      | { status: "jira_error"; error: JiraError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
