import { DurableObject } from "cloudflare:workers";
import {
  appQuestionsPath,
  inputRequired,
  inputResponse,
  pageAnswer,
  type appCaller,
  type InputRequest,
  type PageQuestion,
} from "@platform/contracts";
import { z } from "zod";
import type { ParentEnvironment } from "./types.ts";

// A question waits at most this long for the person, and never past the delegation
// that lets the app act for them.
const lifetimeMs = 5 * 60 * 1000;

// Questions one person can have open in one app at once. Further ones are cancelled.
const maxOpen = 8;

// A page proves the person's sign-in when it connects. A page connected longer ago than an
// app's caller proof lasts reconnects, through sign-in, before it is shown a question, so a
// tab left open after signing out does not show the person's questions.
const signInMs = 5 * 60 * 1000;

// Waiting calls connect here; pages reach the object only through their app's own host.
const callUrl = "https://app-questions.invalid/call";

const pageTag = "page";

const callTag = "call";

type Person = Pick<z.infer<typeof appCaller>, "issuer" | "subject">;

// What a waiting call sends first, and what it receives: null when nobody can answer.
const callQuestion = z.strictObject({ inputRequests: inputRequired.shape.inputRequests });

const callAnswer = z.strictObject({
  inputResponses: z.record(z.string(), inputResponse).nullable(),
});

// A waiting call's socket names its question, which survives hibernation in storage:
// questions can be larger than a socket attachment.
const asked = z.strictObject({ id: z.uuid() });

// When a page connected, and whether it was asked to reconnect through sign-in.
const pageState = z.strictObject({ connectedAt: z.number(), renewing: z.boolean() });

// Both ends send JSON text. Anything else reads as null, which no message schema accepts.
const json = z
  .string()
  .transform((value, context) => {
    try {
      return z.json().parse(JSON.parse(value));
    } catch {
      context.addIssue({ code: "custom", message: "Invalid JSON" });

      return z.NEVER;
    }
  })
  .catch(null);

/**
 * The open pages of one app for one signed-in person. A service the app calls as that person
 * asks its questions here; every open page shows them, and the first answer settles them.
 * Pages and waiting calls both connect with hibernatable WebSockets, so the object sleeps while
 * the person decides. A question belongs to its call's socket and ends with it.
 */
export class AppQuestions extends DurableObject<ParentEnvironment> {
  #pages(except?: WebSocket) {
    return this.ctx
      .getWebSockets(pageTag)
      .filter((page) => page !== except && page.readyState === WebSocket.OPEN);
  }

  #questions() {
    return this.ctx.getWebSockets(callTag).flatMap((call) => {
      const question = asked.safeParse(call.deserializeAttachment());

      if (!question.success) return [];

      const inputRequests = callQuestion.shape.inputRequests.safeParse(
        this.ctx.storage.kv.get(question.data.id),
      );

      return inputRequests.success
        ? [{ call, question: { id: question.data.id, inputRequests: inputRequests.data } }]
        : [];
    });
  }

  // Ends a call's question: its pages stop showing it.
  #settle(call: WebSocket) {
    const question = asked.safeParse(call.deserializeAttachment());

    if (!question.success) return;
    call.serializeAttachment(null);
    this.ctx.storage.kv.delete(question.data.id);
    this.#send({ type: "settled", id: question.data.id });
  }

  #send(message: PageQuestion, pages = this.#pages()) {
    const encoded = JSON.stringify(message);

    for (const page of pages) {
      try {
        page.send(encoded);
      } catch {
        // A page that went away misses the message; it reconnects when it comes back.
      }
    }
  }

  // Shows a new question on the pages whose sign-in is recent; the others reconnect first and
  // then receive it with the questions still waiting.
  #show(question: Omit<Extract<PageQuestion, { type: "question" }>, "type">) {
    const signedIn = this.#pages().filter((page) => {
      const state = pageState.safeParse(page.deserializeAttachment());

      if (state.success && Date.now() - state.data.connectedAt < signInMs) return true;
      page.serializeAttachment({ connectedAt: 0, renewing: true });

      try {
        page.close(4001, "Sign in again");
      } catch {
        // Already closing.
      }

      return false;
    });

    this.#send({ type: "question", ...question }, signedIn);
  }

  // Answers a waiting call and tells the pages its question is gone.
  #answer(call: WebSocket, inputResponses: z.infer<typeof callAnswer>["inputResponses"]) {
    this.#settle(call);

    try {
      call.send(JSON.stringify({ inputResponses }));
      call.close(1000, "Answered");
    } catch {
      // The call stopped waiting.
    }
  }

  override fetch(request: Request) {
    const [client, server] = Object.values(new WebSocketPair());

    if (!client || !server) throw new Error("WebSocket pair is incomplete");
    const call = request.url === callUrl;

    this.ctx.acceptWebSocket(server, [call ? callTag : pageTag]);

    if (!call) {
      server.serializeAttachment({ connectedAt: Date.now(), renewing: false });

      const questions = this.#questions();

      // A page that opens while calls wait shows their questions too.
      for (const { question } of questions) this.#send({ type: "question", ...question }, [server]);

      // Questions of calls that ended while the object restarted have no socket left to clean up.
      const live = new Set(questions.map(({ question }) => question.id));

      for (const [id] of this.ctx.storage.kv.list())
        if (!live.has(id)) this.ctx.storage.kv.delete(id);
    }

    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (this.ctx.getTags(socket).includes(callTag)) {
      const question = callQuestion.safeParse(json.parse(message));

      if (!question.success || this.#pages().length === 0 || this.#questions().length >= maxOpen)
        return this.#answer(socket, null);
      const id = crypto.randomUUID();
      this.ctx.storage.kv.put(id, question.data.inputRequests);
      socket.serializeAttachment({ id });

      return this.#show({ id, inputRequests: question.data.inputRequests });
    }

    const answer = pageAnswer.safeParse(json.parse(message));

    // Answers to questions that are no longer waiting are ignored.
    if (!answer.success) return;
    const waiting = this.#questions().find(({ question }) => question.id === answer.data.id);

    if (waiting) this.#answer(waiting.call, answer.data.inputResponses);
  }

  // Workers reply to a close frame on their own since compatibility date 2026-04-07;
  // replying here as well is harmless and keeps runtimes without that behavior correct.
  override webSocketClose(socket: WebSocket, code: number, reason: string) {
    try {
      if (code >= 1000 && code < 5000 && ![1004, 1005, 1006, 1015].includes(code))
        socket.close(code, reason);
      else socket.close();
    } catch {
      // Some runtimes refuse to send codes such as 1001; the page is gone either way.
    } finally {
      this.#left(socket);
    }
  }

  override webSocketError(socket: WebSocket) {
    this.#left(socket);
  }

  #left(socket: WebSocket) {
    // A call that stopped waiting, because it timed out or its request ended, takes its question.
    if (this.ctx.getTags(socket).includes(callTag)) return this.#settle(socket);

    // A page asked to sign in again comes back for the waiting questions.
    if (pageState.safeParse(socket.deserializeAttachment()).data?.renewing) return;

    // Once the person's last page of the app closes, nobody can answer its questions.
    if (this.#pages(socket).length === 0)
      for (const { call } of this.#questions()) this.#answer(call, null);
  }
}

const questions = (environment: ParentEnvironment, appId: string, person: Person) =>
  environment.WIDEFLEET_APP_QUESTIONS.getByName(
    JSON.stringify([appId, person.issuer, person.subject]),
  );

/**
 * Asks the person on their open pages of the app that made the call and waits for the answers.
 * Returns null when no page is open, too many questions are open, or nobody answers in time.
 */
export const askPerson = async (
  environment: ParentEnvironment,
  appId: string,
  person: Person,
  inputRequests: Record<string, InputRequest>,
  expiresAt: number,
) => {
  const wait = Math.min(expiresAt - Date.now(), lifetimeMs);

  if (wait <= 0) return null;

  const response = await questions(environment, appId, person).fetch(callUrl, {
    headers: { upgrade: "websocket" },
  });

  const socket = response.webSocket;

  if (!socket) throw new Error("App questions did not accept the call");

  socket.accept();

  return new Promise<z.infer<typeof callAnswer>["inputResponses"]>((resolve) => {
    const finish = (inputResponses: z.infer<typeof callAnswer>["inputResponses"]) => {
      clearTimeout(timeout);
      resolve(inputResponses);

      try {
        socket.close(1000, "Done");
      } catch {
        // Already closed.
      }
    };

    const timeout = setTimeout(() => finish(null), wait);

    socket.addEventListener("message", (event) => {
      const answer = callAnswer.safeParse(json.parse(event.data));

      finish(answer.success ? answer.data.inputResponses : null);
    });
    socket.addEventListener("close", () => finish(null));
    socket.addEventListener("error", () => finish(null));
    socket.send(JSON.stringify({ inputRequests }));
  });
};

/** Connects an open page of the app, signed in as the person, to their questions. */
export const connectPage = (
  request: Request,
  environment: ParentEnvironment,
  appId: string,
  person: Person,
) => {
  // Another site's page could open a WebSocket with the person's cookies; only the app's own
  // pages may see and answer its questions.
  if (
    request.headers.get("upgrade")?.toLowerCase() !== "websocket" ||
    request.headers.get("origin") !== new URL(request.url).origin
  )
    return new Response(null, { status: 403 });

  return questions(environment, appId, person).fetch(request);
};

// The script every page loads, and the dialog it loads when a question arrives.
export const questionsScriptPath = `${appQuestionsPath}.js`;

export const questionsDialogPath = `${appQuestionsPath}-dialog.js`;
