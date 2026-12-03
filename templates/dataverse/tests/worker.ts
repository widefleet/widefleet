import { WorkerEntrypoint } from "cloudflare:workers";
import { z } from "zod";
import App, { UserConnection } from "../src/app.ts";
import type { Environment, Properties } from "../src/context.ts";

declare global {
  namespace Cloudflare {
    interface GlobalProps {
      mainModule: typeof import("./worker.ts");
    }
  }
}

interface TestEnvironment extends Omit<Environment, "WIDEFLEET_SECRETS" | "WIDEFLEET_KEYS"> {
  MICROSOFT_CLIENT_ID: string;
  MICROSOFT_CLIENT_SECRET: string;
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

const testEnvironment = (env: TestEnvironment): Environment => ({
  ...env,
  WIDEFLEET_KEYS: keys,
  WIDEFLEET_SECRETS: {
    get: async (name) => {
      const value = env[z.enum(["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"]).parse(name)];

      if (!value) throw new Error("App secret is not configured");

      return value;
    },
  },
});

export class TestApp extends App {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(env));
  }
}

export class TestUserConnection extends UserConnection {
  constructor(ctx: ExecutionContext<Properties>, env: TestEnvironment) {
    super(ctx, testEnvironment(env));
  }
}

// The methods these tests call, as a consuming app declares them. Cloudflare's
// RPC types for the loopback binding fail on recursive JSON results (TS2589,
// cloudflare/workerd#3063).
type Binding = Pick<
  TestApp,
  | "connectionStatus"
  | "listEnvironments"
  | "listRows"
  | "createRow"
  | "createRelatedRow"
  | "getRelatedRow"
  | "callFunction"
  | "getRow"
  | "uploadColumnContent"
  | "batch"
  | "searchV2Query"
  | "deleteRow"
  | "whoAmI"
  | "retrieveTotalRecordCount"
  | "getMetadata"
  | "approvalLevel"
  | "setApprovalLevel"
  | "fetch"
>;

// The environment the tests call.
const sales = "sales.api.crm4.dynamics.com";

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

    if (path === "/rpc/environments") return Response.json(await app.listEnvironments());

    if (path === "/rpc/list")
      return Response.json(
        await app.listRows({
          environment: url.searchParams.get("environment") ?? sales,
          entitySet: "accounts",
          $top: 5,
          $select: ["name", "accountnumber"],
        }),
      );

    if (path === "/rpc/next")
      return Response.json(
        await app.listRows({
          environment: sales,
          entitySet: "accounts",
          nextLink: url.searchParams.get("link") ?? "",
        }),
      );

    if (path === "/rpc/invalid")
      return Response.json(
        // @ts-expect-error Unknown arguments are rejected before anything is sent.
        await app.listRows({ environment: sales, entitySet: "accounts", top: 5 }),
      );

    if (path === "/rpc/create")
      return Response.json(
        await app.createRow({
          environment: sales,
          entitySet: url.searchParams.get("set") ?? "accounts",
          body: { name: url.searchParams.get("name") ?? "New" },
          prefer: "return=representation",
        }),
      );

    // A new account that takes over existing tasks.
    if (path === "/rpc/create-binding")
      return Response.json(
        await app.createRow({
          environment: sales,
          entitySet: "accounts",
          body: {
            name: "New",
            "Account_Tasks@odata.bind": ["/tasks(00000000-0000-0000-0000-000000000002)"],
          },
        }),
      );

    // A function that writes, called by name.
    if (path === "/rpc/increment")
      return Response.json(
        await app.callFunction({
          environment: sales,
          function:
            "IncrementKnowledgeArticleViewCount(Source=@s,ViewDate=2026-11-26,Location=1,Count=1)",
          parameterAliases: { "@s": '{"@odata.id":"knowledgearticles(1)"}' },
        }),
      );

    if (path === "/rpc/related")
      return Response.json(
        await app.createRelatedRow({
          environment: sales,
          entitySet: url.searchParams.get("set") ?? "EntityDefinitions",
          id: url.searchParams.get("id") ?? "LogicalName='new_scrap'",
          navigationProperty: url.searchParams.get("navigation") ?? "Attributes",
          body: { SchemaName: "new_Reason" },
        }),
      );

    if (path === "/rpc/delete")
      return Response.json(
        await app.deleteRow({
          environment: sales,
          entitySet: "accounts",
          id: url.searchParams.get("id") ?? "00000000-0000-0000-0000-000000000001",
        }),
      );

    if (path === "/rpc/who") return Response.json(await app.whoAmI({ environment: sales }));

    if (path === "/rpc/count")
      return Response.json(
        await app.retrieveTotalRecordCount({ environment: sales, EntityNames: ["account"] }),
      );

    // A table's column, read as its derived type when the test names one.
    if (path === "/rpc/column") {
      const column: Parameters<Binding["getRelatedRow"]>[0] = {
        environment: sales,
        entitySet: "EntityDefinitions",
        id: "LogicalName='account'",
        navigationProperty: "Attributes",
        relatedId: "LogicalName='industrycode'",
      };

      const type = url.searchParams.get("type");
      const expand = url.searchParams.get("expand");

      if (type !== null) column.type = type;

      if (expand !== null) column.$expand = expand;

      return Response.json(await app.getRelatedRow(column));
    }

    if (path === "/rpc/batch")
      return Response.json(
        // SAFETY: the tests post batch inputs; batch checks them before anything is sent.
        await app.batch(
          JSON.parse(url.searchParams.get("input") ?? "{}") as Parameters<Binding["batch"]>[0],
        ),
      );

    if (path === "/rpc/unchanged")
      return Response.json(
        await app.getRow({
          environment: sales,
          entitySet: "accounts",
          id: "00000000-0000-0000-0000-000000000001",
          ifNoneMatch: 'W/"1"',
        }),
      );

    if (path === "/rpc/upload")
      return Response.json(
        await app.uploadColumnContent({
          environment: sales,
          entitySet: "accounts",
          id: "00000000-0000-0000-0000-000000000001",
          property: "new_report",
          "x-ms-file-name": "Prüfbericht.pdf",
          body: { mimeType: "application/pdf", base64: "JVBERi0=" },
        }),
      );

    if (path === "/rpc/search")
      return Response.json(
        await app.searchV2Query({ environment: sales, body: { search: "Contoso" } }),
      );

    if (path === "/rpc/function")
      return Response.json(
        await app.callFunction({
          environment: sales,
          function: "msdyn_GetSummary(RecordId=@id)",
          parameterAliases: { "@id": "'it''s'" },
        }),
      );

    if (path === "/rpc/metadata")
      return Response.json(await app.getMetadata({ environment: sales }));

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
