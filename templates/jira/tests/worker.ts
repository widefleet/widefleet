import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import App, { UserConnection } from "../src/app.ts";
import type { OAuthBinding } from "../src/oauth.ts";
import type { Environment, Properties } from "../src/context.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./worker.ts");
    }
  }
}

interface TestEnvironment extends Omit<Environment, "WIDEFLEET_SECRETS" | "WIDEFLEET_KEYS"> {
  TEST_OAUTH?: {
    request(
      caller: NonNullable<Properties["caller"]>,
      input: Parameters<OAuthBinding["request"]>[0],
    ): ReturnType<OAuthBinding["request"]>;
  };
  JIRA_CLIENT_ID: string;
  JIRA_CLIENT_SECRET: string;
}

const encoder = new TextEncoder();

// Stands in for the runtime's key binding with a fixed synthetic key.
const testKey = (algorithm: "AES-GCM" | "HMAC") =>
  crypto.subtle.importKey(
    "raw",
    encoder.encode("synthetic-key-of-thirty-two-byte"),
    algorithm === "HMAC" ? { name: "HMAC", hash: "SHA-256" } : algorithm,
    false,
    algorithm === "HMAC" ? ["sign", "verify"] : ["encrypt", "decrypt"],
  );

const keys: Environment["WIDEFLEET_KEYS"] = {
  sign: async (name, data) =>
    btoa(
      String.fromCharCode(
        ...new Uint8Array(
          await crypto.subtle.sign(
            "HMAC",
            await testKey("HMAC"),
            encoder.encode(`${name}:${data}`),
          ),
        ),
      ),
    ),
  verify: async (name, data, signature) =>
    crypto.subtle.verify(
      "HMAC",
      await testKey("HMAC"),
      Uint8Array.from(atob(signature), (character) => character.charCodeAt(0)),
      encoder.encode(`${name}:${data}`),
    ),
  encrypt: async (name, data) => {
    const iv = crypto.getRandomValues(new Uint8Array(12));

    const sealed = await crypto.subtle.encrypt(
      { name: "AES-GCM", iv, additionalData: encoder.encode(name) },
      await testKey("AES-GCM"),
      encoder.encode(data),
    );

    return `v1.${btoa(String.fromCharCode(...iv, ...new Uint8Array(sealed)))}`;
  },
  decrypt: async (name, ciphertext) => {
    const bytes = Uint8Array.from(atob(ciphertext.slice(3)), (character) =>
      character.charCodeAt(0),
    );

    return new Uint8Array(
      await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(name) },
        await testKey("AES-GCM"),
        bytes.slice(12),
      ),
    );
  },
};

const testEnvironment = (ctx: ExecutionContext<Properties>, env: TestEnvironment): Environment => ({
  ...env,
  WIDEFLEET_KEYS: keys,
  WIDEFLEET_OAUTH: {
    request: async (input) => {
      if (!env.TEST_OAUTH) return null;

      if (!ctx.props.caller) throw new Error("Caller required");

      return env.TEST_OAUTH.request(ctx.props.caller, input);
    },
  },
  WIDEFLEET_SECRETS: {
    get: async (name) => {
      const value = env[z.enum(["JIRA_CLIENT_ID", "JIRA_CLIENT_SECRET"]).parse(name)];

      if (!value) throw new Error("App secret is not configured");

      return value;
    },
  },
});

export class TestApp extends App {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(ctx, env));
  }
}

export class TestUserConnection extends UserConnection {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(ctx, env));
  }
}

// The methods these tests call, as a consuming app declares them. Cloudflare's
// RPC types for the loopback binding fail on recursive JSON results (TS2589,
// cloudflare/workerd#3063).
type Binding = Pick<
  TestApp,
  | "connectionStatus"
  | "listSites"
  | "searchAndReconsileIssuesUsingJql"
  | "createIssue"
  | "deleteIssue"
  | "notify"
  | "addAttachment"
  | "getAttachmentContent"
  | "getAllBoards"
  | "getAgileIssue"
  | "deleteProjectAsynchronously"
  | "approvalLevel"
  | "setApprovalLevel"
  | "fetch"
>;

// Widefleet supplies these props after verifying the signed-in caller, and the
// user's answer when it calls a method again after a question.
export default class Host extends WorkerEntrypoint<TestEnvironment> {
  override async fetch(request: Request) {
    const subject = request.headers.get("test-subject");
    const answer = request.headers.get("test-answer");

    const caller = subject
      ? {
          issuer: request.headers.get("test-issuer") ?? "https://identity.example.test",
          subject,
          name: subject,
        }
      : null;

    // The app whose binding made the call; absent for calls from agents and pages.

    const appId = request.headers.get("test-caller-app");

    const callerApp = appId ? { id: appId, origin: `https://${appId}.apps.example.test` } : null;

    const input = answer
      ? {
          inputResponses: {
            approve: {
              action: z.enum(["accept", "decline"]).parse(answer),
              ...(request.headers.has("test-approve-app") && { content: { approveApp: true } }),
            },
          },
        }
      : undefined;

    const stub: unknown = this.ctx.exports.TestApp(
      input ? { props: { caller, callerApp, input } } : { props: { caller, callerApp } },
    );

    // SAFETY: TestApp implements every Binding method; the loopback stub calls
    // them over RPC with the same arguments and results.
    const app = stub as Binding;
    const connection = this.ctx.exports.TestUserConnection({ props: { caller, callerApp: null } });
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/rpc/personal/status") return Response.json(await connection.status());

    if (path === "/rpc/personal/prepare")
      return Response.json(
        await connection.prepare(z.object({ completionUrl: z.url() }).parse(await request.json())),
      );

    if (path === "/rpc/personal/disconnect") return Response.json(await connection.disconnect());

    if (path === "/rpc/status") return Response.json(await app.connectionStatus());

    if (path === "/rpc/sites") return Response.json(await app.listSites());

    const cloudId = url.searchParams.get("cloudId") ?? "1b2c3d4e-5f60-4a7b-8c9d-0e1f2a3b4c5d";

    if (path === "/rpc/list")
      return Response.json(
        await app.searchAndReconsileIssuesUsingJql({
          cloudId,
          jql: "assignee = currentUser() ORDER BY updated DESC",
          fields: ["summary", "status"],
          maxResults: 50,
        }),
      );

    if (path === "/rpc/invalid")
      return Response.json(
        // @ts-expect-error Unknown arguments are rejected before anything is sent.
        await app.searchAndReconsileIssuesUsingJql({ cloudId, query: "x" }),
      );

    if (path === "/rpc/create")
      return Response.json(
        await app.createIssue({
          cloudId,
          body: {
            fields: {
              project: { key: "WF" },
              issuetype: { name: "Task" },
              summary: url.searchParams.get("summary") ?? "Notes",
            },
          },
        }),
      );

    if (path === "/rpc/delete")
      return Response.json(await app.deleteIssue({ cloudId, issueIdOrKey: "WF-1" }));

    if (path === "/rpc/notify")
      return Response.json(
        await app.notify({
          cloudId,
          issueIdOrKey: "WF-1",
          body: { subject: "Bitte prüfen", textBody: "Das Angebot wartet auf dich." },
        }),
      );

    if (path === "/rpc/attach")
      return Response.json(
        await app.addAttachment({
          cloudId,
          issueIdOrKey: "WF-1",
          body: {
            file: [
              { mimeType: "text/plain", text: "Grüße ✓", name: "Grüße an Jürgen.txt" },
              {
                mimeType: "application/octet-stream",
                base64: url.searchParams.get("base64") ?? "",
              },
            ],
          },
        }),
      );

    if (path === "/rpc/download")
      return Response.json(
        await app.getAttachmentContent({
          cloudId,
          id: "10100",
          redirect: url.searchParams.get("redirect") !== "false",
        }),
      );

    if (path === "/rpc/boards")
      return Response.json(await app.getAllBoards({ cloudId, type: ["scrum", "kanban"] }));

    if (path === "/rpc/agile-issue")
      return Response.json(
        await app.getAgileIssue({ cloudId, issueIdOrKey: "WF-1", fields: ["summary", "sprint"] }),
      );

    if (path === "/rpc/delete-project")
      return Response.json(
        await app.deleteProjectAsynchronously({ cloudId, projectIdOrKey: "WF" }),
      );

    if (path === "/rpc/level") return Response.json(await app.approvalLevel());

    if (path === "/rpc/set-level")
      return Response.json(
        await app.setApprovalLevel({
          level: z
            .enum(["all_changes", "updates_and_deletions", "none"])
            .parse(url.searchParams.get("level")),
        }),
      );

    return app.fetch(request);
  }
}
