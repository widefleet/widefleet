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
      const value = env[z.enum(["MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET"]).parse(name)];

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
  | "listChildren"
  | "getContent"
  | "createChild"
  | "replaceContent"
  | "deleteDriveItem"
  | "listSites"
  | "getSite"
  | "getWebPartPosition"
  | "listItems"
  | "createItem"
  | "updateItemFields"
  | "updateSitePage"
  | "publishSitePage"
  | "getWebPartsByPosition"
  | "listItemActivities"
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
    // Runtimes released before `callerApp` leave the prop out.
    const named = request.headers.has("test-older-runtime") ? {} : { callerApp };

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
      input ? { props: { caller, ...named, input } } : { props: { caller, ...named } },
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

    if (path === "/rpc/list")
      return Response.json(
        await app.listChildren({
          driveId: "drive-1",
          driveItemId: "root",
          $top: 5,
          $select: ["id", "name"],
        }),
      );

    if (path === "/rpc/next")
      return Response.json(
        await app.listChildren({ nextLink: url.searchParams.get("link") ?? "" }),
      );

    if (path === "/rpc/invalid")
      return Response.json(
        // @ts-expect-error Unknown arguments are rejected before anything is sent.
        await app.listChildren({ driveId: "drive-1", driveItemId: "root", top: 5 }),
      );

    if (path === "/rpc/content")
      return Response.json(await app.getContent({ driveId: "drive-1", driveItemId: "file-1" }));

    if (path === "/rpc/create")
      return Response.json(
        await app.createChild({
          driveId: "drive-1",
          driveItemId: "root",
          body: { name: url.searchParams.get("name") ?? "Reports", folder: {} },
        }),
      );

    if (path === "/rpc/upload")
      return Response.json(
        await app.replaceContent({
          driveId: "drive-1",
          driveItemId: "file-1",
          body: { mimeType: "text/plain", text: "new content" },
        }),
      );

    if (path === "/rpc/delete")
      return Response.json(
        await app.deleteDriveItem({
          driveId: "drive-1",
          driveItemId: url.searchParams.get("id") ?? "file-1",
        }),
      );

    if (path === "/rpc/sites") return Response.json(await app.listSites({ search: "sales" }));

    if (path === "/rpc/site-by-path")
      return Response.json(
        await app.getSite({ siteId: "contoso.sharepoint.com:/sites/Vertrieb & Marketing:" }),
      );

    if (path === "/rpc/web-part-position")
      return Response.json(
        await app.getWebPartPosition({
          siteId: "site-1",
          baseSitePageId: "page-1",
          webPartId: "web-part-1",
        }),
      );

    if (path === "/rpc/items")
      return Response.json(
        await app.listItems({
          siteId: "site-1",
          listId: "Leads",
          $expand: ["fields(select=Title,Status)"],
        }),
      );

    if (path === "/rpc/create-item")
      return Response.json(
        await app.createItem({
          siteId: "site-1",
          listId: "Leads",
          body: { fields: { Title: "Müller GmbH", Status: "Neu" } },
        }),
      );

    if (path === "/rpc/update-fields")
      return Response.json(
        await app.updateItemFields({
          siteId: "site-1",
          listId: "Leads",
          listItemId: "7",
          body: { Status: "Gewonnen" },
        }),
      );

    if (path === "/rpc/update-page")
      return Response.json(
        await app.updateSitePage({
          siteId: "site-1",
          baseSitePageId: "page-1",
          body: { title: "Übersicht" },
        }),
      );

    if (path === "/rpc/publish-page")
      return Response.json(
        await app.publishSitePage({ siteId: "site-1", baseSitePageId: "page-1" }),
      );

    if (path === "/rpc/web-parts")
      return Response.json(
        await app.getWebPartsByPosition({
          siteId: "site-1",
          baseSitePageId: "page-1",
          isInVerticalSection: true,
        }),
      );

    if (path === "/rpc/item-activities")
      return Response.json(
        await app.listItemActivities({ siteId: "site-1", listId: "Leads", listItemId: "7" }),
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
