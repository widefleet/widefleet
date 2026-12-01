import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
import {
  inputRequired,
  inputResponse,
  type mcpClaims,
  mcpServiceCall,
  type InputRequest,
  type InputResponse,
} from "@platform/contracts";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";
import { mcpCredentialFor } from "./mcp-authorization.ts";
import { runMcpService } from "./mcp-services.ts";
import { executeMcpCode } from "./mcp-code.ts";

// A question waits at most this long for the person, and never past the agent's credential.
const questionMs = 5 * 60 * 1000;

// Durable Objects keep an outbound call alive for at most 15 minutes. A run that is still
// going then has been lost, so its caller learns that instead of waiting for ever.
const runMs = 14 * 60 * 1000;

/** One MCP tool call that runs apart from the request that started it. */
export const mcpRun = z.discriminatedUnion("tool", [
  z.strictObject({ tool: z.literal("call"), input: mcpServiceCall }),
  z.strictObject({ tool: z.literal("execute"), code: z.string().min(1).max(32768) }),
]);

export type McpRunTool = z.infer<typeof mcpRun>;

type RunProps = {
  run: McpRunTool;
  id: string;
  token: string;
  organizationId: string | null;
  // The claims the request verified. Company tokens are not exchanged again for the run.
  claims: z.infer<typeof mcpClaims>;
};

const inputRequests = inputRequired.shape.inputRequests;

export const runEvent = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("question"), id: z.uuid(), inputRequests }),
  z.strictObject({ type: z.literal("result"), value: z.json() }),
  z.strictObject({ type: z.literal("error"), message: z.string() }),
]);

export type RunEvent = z.infer<typeof runEvent>;

const responses = z.record(z.string(), inputResponse);

type Asked = {
  inputRequests: Record<string, InputRequest>;
  settle: (answers: Record<string, InputResponse> | null) => void;
};

/**
 * Where a run's questions meet the MCP requests that answer them. It never calls into the run:
 * an object called back by the work it started waits for itself on some runtimes.
 */
export class McpQuestions extends DurableObject<ParentEnvironment> {
  #asked = new Map<string, Asked>();
  #ended: RunEvent | undefined;
  #deadline = Date.now() + runMs;
  #listeners: (() => void)[] = [];

  #changed() {
    for (const listener of this.#listeners.splice(0)) listener();
  }

  // Waits until the condition holds, checking it whenever something changes.
  async #until(condition: () => boolean) {
    while (!condition()) await new Promise<void>((resolve) => this.#listeners.push(resolve));
  }

  #event(): RunEvent | undefined {
    for (const [id, asked] of this.#asked)
      return { type: "question", id, inputRequests: asked.inputRequests };

    return this.#ended;
  }

  #settle(id: string, answers: Record<string, InputResponse> | null) {
    const asked = this.#asked.get(id);

    if (!asked) return false;
    this.#asked.delete(id);
    asked.settle(answers);
    this.#changed();

    return true;
  }

  /**
   * The run's next question, or how it ended, as JSON text: Workers RPC types of recursive JSON
   * values exceed the compiler's depth.
   */
  async next(): Promise<string> {
    for (;;) {
      const event = this.#event();

      if (event) return JSON.stringify(event);
      const wait = this.#deadline - Date.now();

      if (wait <= 0) return JSON.stringify({ type: "error", message: "The run was interrupted" });
      await new Promise<void>((resolve) => {
        const timeout = setTimeout(resolve, wait);
        this.#listeners.push(() => {
          clearTimeout(timeout);
          resolve();
        });
      });
    }
  }

  /** Asks the person through the agent's client. Null when nobody answers in time. */
  ask(requests: Record<string, InputRequest>, expiresAt: number) {
    const wait = Math.min(expiresAt - Date.now(), questionMs);

    // A run that ended asks nobody.
    if (wait <= 0 || this.#ended) return Promise.resolve(null);
    const id = crypto.randomUUID();

    return new Promise<Record<string, InputResponse> | null>((resolve) => {
      const timeout = setTimeout(() => this.#settle(id, null), wait);
      this.#asked.set(id, {
        inputRequests: requests,
        settle: (answers) => {
          clearTimeout(timeout);
          resolve(answers);
        },
      });
      this.#changed();
    });
  }

  /** A waiting question, to show it in a form. */
  question(id: string) {
    return this.#asked.get(id)?.inputRequests ?? null;
  }

  /** Answers a waiting question and returns what the run does next. */
  answer(id: string, answers: Record<string, InputResponse>) {
    if (!this.#settle(id, responses.parse(answers)))
      return JSON.stringify({
        type: "error",
        message: "This question no longer waits for an answer",
      });

    return this.next();
  }

  /** Ends the run: questions still waiting are cancelled and never shown. */
  end(encoded: string) {
    this.#ended = runEvent.parse(JSON.parse(encoded));

    for (const id of this.#asked.keys()) this.#settle(id, null);
    this.#changed();
  }

  /** Resolves once a question waits, from the run itself or from an app it reached. */
  async asked() {
    await this.#until(() => this.#asked.size > 0);
  }

  /** Resolves once no question waits. */
  async answered() {
    await this.#until(() => this.#asked.size === 0);
  }
}

const questions = (environment: ParentEnvironment, id: string) =>
  environment.WIDEFLEET_MCP_QUESTIONS.getByName(id);

/** Owns a run: it keeps the run going after the request that started it has ended. */
export class McpRunner extends DurableObject<ParentEnvironment> {
  start(props: RunProps) {
    const channel = questions(this.env, props.id);

    void (async () => {
      let event;

      try {
        // The run returns JSON text, so it is the result's value as it stands.
        event = `{"type":"result","value":${await this.ctx.exports.McpRun({ props }).run()}}`;
      } catch (error) {
        event = JSON.stringify({
          type: "error",
          message: error instanceof Error ? error.message : "The run failed",
        });
      }

      await channel.end(event);
    })();
  }
}

/** Runs one MCP tool call; its questions go to the run's question object. */
export class McpRun extends WorkerEntrypoint<ParentEnvironment, RunProps> {
  // JSON text: Workers RPC types of recursive JSON values exceed the compiler's depth.
  async run(): Promise<string> {
    const { run, id, token, organizationId, claims } = this.ctx.props;
    const credential = mcpCredentialFor(this.env, token, organizationId, claims);
    const channel = questions(this.env, id);
    const expiresAt = claims.exp * 1000;

    const runQuestions = {
      id,
      ask: (requests: Record<string, InputRequest>) => channel.ask(requests, expiresAt),
      asked: () => channel.asked(),
      answered: () => channel.answered(),
    };

    const value =
      run.tool === "call"
        ? z
            .json()
            .parse(
              (await runMcpService(this.env, this.ctx, credential, run.input, runQuestions)) ??
                null,
            )
        : await executeMcpCode(this.env, this.ctx, credential, run.code, runQuestions);

    return JSON.stringify(value);
  }
}

/** Starts a run; its first question, or how it ended, follows from `nextMcpEvent`. */
export const startMcpRun = async (
  environment: ParentEnvironment,
  run: McpRunTool,
  token: string,
  organizationId: string | null,
  claims: z.infer<typeof mcpClaims>,
) => {
  const id = crypto.randomUUID();

  await environment.WIDEFLEET_MCP_RUNNERS.getByName(id).start({
    run,
    id,
    token,
    organizationId,
    claims,
  });

  return id;
};

/** The run's next question, or how it ended. */
export const nextMcpEvent = async (environment: ParentEnvironment, id: string) =>
  runEvent.parse(JSON.parse(await questions(environment, id).next()));

export const answerMcpRun = async (
  environment: ParentEnvironment,
  id: string,
  question: string,
  answers: Record<string, InputResponse>,
) => runEvent.parse(JSON.parse(await questions(environment, id).answer(question, answers)));

export const mcpRunQuestion = async (
  environment: ParentEnvironment,
  id: string,
  question: string,
) => inputRequests.nullable().parse(await questions(environment, id).question(question));

/**
 * Where a question's token answers: the client's own retry of the tool call, the agent's request
 * to show the form, or the form itself. A token answers only on its own channel, so an agent that
 * relays a question to the form cannot answer it in the person's place.
 */
export type QuestionChannel = "client" | "relay" | "form";

const questionToken = z.strictObject({
  purpose: z.literal("widefleet-mcp-question/v1"),
  run: z.uuid(),
  question: z.uuid(),
  tool: z.enum(["call", "execute"]),
  channel: z.enum(["client", "relay", "form"]),
  organizationId: z.string(),
  issuer: z.string(),
  subject: z.string(),
  expiresAt: z.number(),
});

export type QuestionToken = z.infer<typeof questionToken>;

const encoder = new TextEncoder();

const signingKey = (secret: string) =>
  crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
    "verify",
  ]);

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const unbase64url = (value: string) =>
  Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
    character.charCodeAt(0),
  );

export const sealQuestion = async (
  secret: string,
  fields: Omit<QuestionToken, "purpose" | "expiresAt">,
) => {
  const value = encoder.encode(
    JSON.stringify(
      questionToken.parse({
        purpose: "widefleet-mcp-question/v1",
        ...fields,
        expiresAt: Date.now() + questionMs,
      }),
    ),
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign("HMAC", await signingKey(secret), value),
  );

  return `${base64url(value)}.${base64url(signature)}`;
};

/** The question a token names, when it was issued to this person for this channel. */
export const openQuestion = async (
  secret: string,
  token: string,
  expected: Pick<QuestionToken, "channel" | "organizationId" | "issuer" | "subject">,
) => {
  const invalid = new Error("Invalid or expired input request state");
  const [payload, signature] = token.split(".");

  if (!payload || !signature) throw invalid;

  let opened;

  try {
    const value = unbase64url(payload);

    if (
      !(await crypto.subtle.verify("HMAC", await signingKey(secret), unbase64url(signature), value))
    )
      throw invalid;
    opened = questionToken.parse(JSON.parse(new TextDecoder().decode(value)));
  } catch {
    throw invalid;
  }

  if (
    opened.expiresAt <= Date.now() ||
    opened.channel !== expected.channel ||
    opened.organizationId !== expected.organizationId ||
    opened.issuer !== expected.issuer ||
    opened.subject !== expected.subject
  )
    throw invalid;

  return opened;
};

/** Asks the person of an agent's run, for a service the run reached through other apps. */
export const askMcpRun = (
  environment: ParentEnvironment,
  id: string,
  inputRequests: Record<string, InputRequest>,
  expiresAt: number,
) => questions(environment, id).ask(inputRequests, expiresAt);
