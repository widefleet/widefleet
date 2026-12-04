// Shared by the generated templates: the template generator copies this file into
// each template's src. Edit it in packages/template-generator/src/runtime.

import { z } from "zod";
import { actionLabels } from "./action-labels.ts";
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

// What a kind of change can do. A change that may send, such as an event that may
// invite guests, does not always send.
const changeWords: Record<Change, string> = {
  create: "It creates data.",
  update: "It changes existing data.",
  delete: "It deletes or replaces data.",
  send: "It can send something to other people.",
};

const jsonObject = z.record(z.string(), z.json());

const jsonScalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);

const longString = z.string().min(maxPreviewString + 1);

// Abbreviations people read in capitals.
const abbreviations = new Map([
  ["id", "ID"],
  ["ids", "IDs"],
  ["url", "URL"],
  ["urls", "URLs"],
  ["uri", "URI"],
  ["html", "HTML"],
]);

/** A name as words: "driveItemId" and "drive_item_id" read "Drive item ID". */
const label = (key: string) => {
  const words = key
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter((word) => word.length > 0)
    .map((word) => abbreviations.get(word.toLowerCase()) ?? word.toLowerCase());

  const text = words.join(" ");

  return text.length > 0 ? `${text.charAt(0).toUpperCase()}${text.slice(1)}` : key;
};

const scalar = (value: z.infer<typeof jsonScalar>) => {
  if (value === null) return "none";

  if (value === "") return "(empty)";

  if (value === true) return "yes";

  if (value === false) return "no";

  return String(value);
};

// A few short values on one line, separated by commas; longer lists get a line per value.
const inline = z
  .array(jsonScalar)
  .refine(
    (items) =>
      items.every((item) => !/[,\n]/.test(scalar(item))) &&
      items.map(scalar).join(", ").length <= maxPreviewString,
  );

// A field and its value as lines; nested values are indented beneath it.
const field = (head: string, value: JsonValue, indent: string): string[] => {
  const inner = `${indent}  `;
  const single = jsonScalar.safeParse(value);

  if (single.success) {
    const [first, ...rest] = scalar(single.data).split("\n");

    return [`${indent}${head} ${first}`, ...rest.map((line) => `${inner}${line}`)];
  }

  if (Array.isArray(value)) {
    if (value.length === 0) return [`${indent}${head} none`];
    const short = inline.safeParse(value);

    if (short.success) return [`${indent}${head} ${short.data.map(scalar).join(", ")}`];

    return [`${indent}${head}`, ...value.flatMap((item) => listItem(item, inner))];
  }

  const entries = Object.entries(jsonObject.parse(value));

  if (entries.length === 0) return [`${indent}${head} none`];

  return [
    `${indent}${head}`,
    ...entries.flatMap(([key, nested]) => field(`${label(key)}:`, nested, inner)),
  ];
};

// One item of a list, starting with a dash; an object's first field follows the dash.
const listItem = (value: JsonValue, indent: string): string[] => {
  const object = jsonObject.safeParse(value);

  if (!object.success || Object.keys(object.data).length === 0) return field("-", value, indent);
  const inner = `${indent}  `;

  const [first = "", ...rest] = Object.entries(object.data).flatMap(([key, nested]) =>
    field(`${label(key)}:`, nested, inner),
  );

  return [`${indent}- ${first.slice(inner.length)}`, ...rest];
};

// A request body (REST) and the input argument (GraphQL) hold a change's fields.
const wrappers = new Set(["body", "input"]);

/**
 * The input as indented lines without JSON syntax, so people who do not read code can
 * check it. The fields of a request body or input argument stand beside the other
 * inputs, unless a name then appears twice.
 */
const readable = (input: JsonValue) => {
  if (Array.isArray(input)) return input.flatMap((item) => listItem(item, ""));
  const single = jsonScalar.safeParse(input);

  if (single.success) return scalar(single.data).split("\n");
  const object = Object.entries(jsonObject.parse(input));

  const flat = object.flatMap(([key, value]): [string, JsonValue][] => {
    const fields = jsonObject.safeParse(value);

    return wrappers.has(key) && fields.success ? Object.entries(fields.data) : [[key, value]];
  });

  const names = new Set(flat.map(([key]) => key));
  const entries = names.size === flat.length ? flat : object;

  return entries.flatMap(([key, value]) => field(`${label(key)}:`, value, ""));
};

// Long strings shortened, with their length stated.
const shorten = (value: JsonValue): JsonValue => {
  if (Array.isArray(value)) return value.map(shorten);
  const object = jsonObject.safeParse(value);

  if (object.success)
    return Object.fromEntries(
      Object.entries(object.data).map(([key, nested]) => [key, shorten(nested)]),
    );

  const long = longString.safeParse(value);

  return long.success
    ? `${long.data.slice(0, maxPreviewString)}… (${long.data.length} characters)`
    : value;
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
  const action = actionLabels.get(operation) ?? `${label(operation)}.`;
  const ask = `Run this ${service} action? ${action}\n${changeWords[change]}`;
  const details = readable(input);
  const fields = app ? approveAppField(service, app) : {};

  if (details.length === 0) return question(ask, fields);
  const exact = `${ask}\n\nInput:\n${details.join("\n")}`;

  if (exact.length <= maxMessage) return question(exact, fields);
  const head = `${ask}\n\nThe input is shortened for review. Approving runs the change with the complete input.\n\nInput:`;
  const lines = readable(shorten(input));
  const shown: string[] = [];

  // Whole lines while they fit, leaving room to say how many are left out.
  for (const line of lines) {
    const left = `… ${lines.length - shown.length - 1} more lines not shown.`;

    if ([head, ...shown, line, left].join("\n").length > maxMessage) break;
    shown.push(line);
  }

  const rest = lines.length - shown.length;

  return question(
    [head, ...shown, ...(rest > 0 ? [`… ${rest} more lines not shown.`] : [])]
      .join("\n")
      .slice(0, maxMessage),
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
