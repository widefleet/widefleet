import type { ApprovalQuestion } from "./approval.ts";

/** Why a call could not use the user's HubSpot account. `connectUrl` lets the user fix it. */
export type ConnectionProblem =
  | { status: "authentication_required" }
  | { status: "setup_required"; missing: string[]; connectUrl: string }
  | { status: "connection_required"; connectUrl: string }
  | { status: "reconnect_required"; connectUrl: string }
  | { status: "refresh_failed" }
  | {
      status: "rate_limited";
      retryAfter: string | null;
      /**
       * The limit HubSpot reached: `TEN_SECONDLY_ROLLING` passes within seconds,
       * `DAILY` at midnight in the account's time zone.
       */
      policyName: string | null;
    };

/**
 * An error HubSpot reported for a request, such as an unknown record, invalid
 * input or a missing permission, with HubSpot's own fields.
 */
export interface HubSpotError {
  message?: string | undefined;
  /** Such as `OBJECT_NOT_FOUND`, `VALIDATION_ERROR` or `MISSING_SCOPES`. */
  category?: string | undefined;
  subCategory?: string | undefined;
  /** Identifies the request to HubSpot's support. */
  correlationId?: string | undefined;
  /** The individual problems, such as each invalid property of a batch. */
  errors?:
    | {
        message?: string | undefined;
        code?: string | undefined;
        /** Where the problem is, such as the property's name. */
        in?: string | undefined;
        subCategory?: string | undefined;
        context?: Record<string, string[]> | undefined;
      }[]
    | undefined;
  /** Details by name, such as the scopes a `MISSING_SCOPES` error needs. */
  context?: Record<string, string[]> | undefined;
  /** The HTTP status HubSpot answered with. */
  status: number;
}

/** A result other than a question, which has no `resultType`. */
export type Answered<R> = R & { resultType?: undefined };

/** The result of a HubSpot method: the data, a question, or why there is no data. */
export type HubSpotResult<T> =
  | ApprovalQuestion
  | Answered<
      | { status: "connected"; data: T }
      | { status: "hubspot_error"; error: HubSpotError }
      | { status: "declined" }
      | { status: "too_large"; maximumBytes: number }
      | ConnectionProblem
    >;
