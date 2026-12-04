// Shared by the generated templates: the template generator copies this file into
// each template's src. Edit it in packages/template-generator/src/runtime.

import { z } from "zod";
import { approvalLevels, defaultApprovalLevel } from "./approval-levels.ts";
import { caller, callerId, type CallerApp, type Properties } from "./context.ts";
import type { JsonValue } from "./selection.ts";

/**
 * When a user is asked before a change runs, from most to least careful:
 * every change, changes that alter, delete or send, or never. Reads never ask.
 * Each app offers the levels that differ for it in approval-levels.ts.
 */
export type Level = "all_changes" | "updates_and_deletions" | "none";

export type ApprovalLevel = (typeof approvalLevels)[number];

export const approvalLevel = z.enum(approvalLevels);

export type Change = "create" | "update" | "delete" | "send";

/** Whether a change asks the user first at an approval level. */
export const asks = (level: Level, change: Change) =>
  change === "create" ? level === "all_changes" : level !== "none";

/** Whether moving from one level to another asks fewer questions. */
export const loosens = (from: ApprovalLevel, to: ApprovalLevel) =>
  approvalLevels.indexOf(to) > approvalLevels.indexOf(from);

/** An app a user lets change data with their account without asking. */
export interface ApprovedApp {
  id: string;
  origin: string;
}

/**
 * Each Widefleet user's level, and the apps they let change data without
 * asking, kept in the app's database.
 */
export const approvals = (database: D1Database, userId: string) => {
  const level = async () => {
    const saved = await database
      .prepare("SELECT level FROM approval_level WHERE userId = ?")
      .bind(userId)
      .first("level");

    return saved === null ? defaultApprovalLevel : approvalLevel.parse(saved);
  };

  const apps = async () =>
    z
      .array(z.object({ id: z.string(), origin: z.string() }))
      .parse(
        (
          await database
            .prepare(
              "SELECT appId AS id, origin FROM approved_app WHERE userId = ? ORDER BY origin, appId",
            )
            .bind(userId)
            .all()
        ).results,
      );

  return {
    level,
    set: async (level: ApprovalLevel) => {
      await database
        .prepare(
          "INSERT INTO approval_level (userId, level) VALUES (?, ?) ON CONFLICT (userId) DO UPDATE SET level = excluded.level",
        )
        .bind(userId, level)
        .run();
    },
    apps,
    /** What the app's page shows: the level and the apps that change without asking. */
    choices: async () => ({ level: await level(), apps: await apps() }),
    /** Whether a change asks first: by the level, unless the calling app may change without asking. */
    asksBefore: async (change: Change, app: CallerApp | null) =>
      asks(await level(), change) &&
      (app === null ||
        (await database
          .prepare("SELECT 1 FROM approved_app WHERE userId = ? AND appId = ?")
          .bind(userId, app.id)
          .first()) === null),
    approveApp: async (app: CallerApp) => {
      await database
        .prepare(
          "INSERT INTO approved_app (userId, appId, origin) VALUES (?, ?, ?) ON CONFLICT (userId, appId) DO UPDATE SET origin = excluded.origin",
        )
        .bind(userId, app.id, app.origin)
        .run();
    },
    removeApp: async (appId: string) => {
      await database
        .prepare("DELETE FROM approved_app WHERE userId = ? AND appId = ?")
        .bind(userId, appId)
        .run();
    },
  };
};

export type ApprovalChoices = Awaited<ReturnType<ReturnType<typeof approvals>["choices"]>>;

/** A question for the user before a change runs. Widefleet shows it and calls again with the answer. */
export interface ApprovalQuestion {
  resultType: "input_required";
  /** Absent: a question has no status, so callers can check either field. */
  status?: undefined;
  inputRequests: {
    approve: {
      message: string;
      requestedSchema: {
        type: "object";
        properties: Record<string, { type: "boolean"; title: string; description: string }>;
      };
    };
  };
}

// Widefleet shows questions of up to 4096 characters.
const maxMessage = 4096;

const maxPreviewString = 200;

const longString = z.string().min(maxPreviewString + 1);

export const question = (
  message: string,
  properties: ApprovalQuestion["inputRequests"]["approve"]["requestedSchema"]["properties"] = {},
): ApprovalQuestion => ({
  resultType: "input_required",
  inputRequests: {
    approve: { message, requestedSchema: { type: "object", properties } },
  },
});

// Offered when an app's code makes the change, so the user can let that app
// change data from then on without asking again.
const approveAppField = (service: string, app: CallerApp) => ({
  approveApp: {
    type: "boolean" as const,
    title: `Let ${new URL(app.origin).host} change ${service} without asking`,
    description: `Applies to your account from now on. You can ask again on the ${service} app's page.`,
  },
});

const changeWords: Record<Change, string> = {
  create: "creates data",
  update: "changes existing data",
  delete: "deletes or replaces data",
  send: "sends something to other people",
};

/**
 * The question asked before a change runs, with the operation and its input.
 * When they do not fit, long strings are shortened with their length stated;
 * the approved call still runs with the complete input. When an app made the
 * call, the user can also let that app change data without asking.
 */
export const changeQuestion = (
  service: string,
  operation: string,
  change: Change,
  input: JsonValue,
  app: CallerApp | null,
) => {
  const ask = `Run the ${service} change "${operation}"? It ${changeWords[change]}.`;
  const exact = `${ask}\n\nInput:\n${JSON.stringify(input, null, 2)}`;
  const fields = app ? approveAppField(service, app) : {};

  if (exact.length <= maxMessage) return question(exact, fields);

  const shortened = JSON.stringify(
    input,
    (_, value: JsonValue) => {
      const long = longString.safeParse(value);

      return long.success
        ? `${long.data.slice(0, maxPreviewString)}… (${long.data.length} characters)`
        : value;
    },
    2,
  );

  return question(
    `${ask}\n\nInput, shortened for review. Approving runs the change with the complete input:\n${shortened}`.slice(
      0,
      maxMessage,
    ),
    fields,
  );
};

/** The user's response to a change question. */
export const approveResponse = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ approveApp: z.boolean().optional() }).optional(),
});

/** The answer Widefleet passes back after the user responded to a question. */
export const approvalAnswer = z
  .object({ inputResponses: z.object({ approve: approveResponse.optional() }) })
  .optional();

/** Remembers that the user let the calling app change data without asking. */
export const rememberApp = async (
  user: ReturnType<typeof approvals>,
  app: CallerApp | null,
  answer: z.infer<typeof approveResponse>,
) => {
  if (app && answer.action === "accept" && answer.content?.approveApp) await user.approveApp(app);
};

/**
 * Whether a change may run: null when the person approved it, or when their
 * level or their choice for the calling app lets it run; otherwise the question
 * to ask or the declined result. The input is read only to ask.
 */
export const approveChange = async (
  database: D1Database,
  properties: Properties & { input?: unknown },
  service: string,
  operation: string,
  change: Change,
  input: () => JsonValue,
) => {
  const user = approvals(database, await callerId(caller.parse(properties.caller)));
  const app = properties.callerApp ?? null;
  const answer = approvalAnswer.parse(properties.input)?.inputResponses.approve;

  // An answer stands, even when the person let the app change without asking
  // while this question waited: a declined change never runs.
  if (answer) {
    if (answer.action !== "accept") return { status: "declined" } as const;
    await rememberApp(user, app, answer);

    return null;
  }

  return (await user.asksBefore(change, app))
    ? changeQuestion(service, operation, change, input(), app)
    : null;
};
