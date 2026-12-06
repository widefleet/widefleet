import type { ApprovalQuestion } from "./approval.ts";
import type { JsonValue } from "./selection.ts";

/** Why a call could not use the user's Lexware organization. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "permission_required"; connectUrl: string }
  | { status: "rate_limited"; retryAfter: string | null };

/**
 * An error Lexware answered a request with, such as a validation error (406),
 * an outdated `version` (409) or a feature the organization's contract lacks (402).
 */
export interface LexwareError {
  /** The HTTP status Lexware answered with. */
  status: number;
  /**
   * The error as Lexware sent it, or null when it sent none. Contacts, files
   * and vouchers answer `{ IssueList: [{ i18nKey, source, type, ... }] }`; the
   * other endpoints `{ status, error, message, traceId, details: [{ violation,
   * field, message }] }`.
   */
  body: JsonValue | null;
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a Lexware method: the data, a question, or why there is no data. */
export type LexwareResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T }
      | { status: "lexware_error"; error: LexwareError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
