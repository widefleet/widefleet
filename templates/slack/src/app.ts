import { WorkerEntrypoint } from "cloudflare:workers";
import { SlackApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, saveApprovalLevel } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import { binaryContent, type BinaryContent, type UploadContent } from "./content.ts";
import { caller, callerId, type Environment, type Properties } from "./context.ts";
import { initialize } from "./database.ts";
import { InvalidRequest, maximumResponseBytes } from "./input.ts";
import type { SlackResult } from "./results.ts";
import { approve } from "./run.ts";

/**
 * Use the current user's Slack workspace through Slack's Web API, as that
 * person. Each offered Web API method is a method of the same name in camel
 * case, such as `chatPostMessage` for `chat.postMessage`. Reading never asks;
 * methods that create, change, delete or send ask the user first according to
 * their approval level.
 *
 * @remarks
 * Inputs and results keep Slack's argument and field names. Methods Slack
 * serves with GET take their arguments directly; the others take them as
 * `body`. Every result has `ok: true`; Slack's errors, such as
 * `channel_not_found` or `not_in_channel`, return `slack_error` with Slack's
 * error code.
 *
 * Lists answer with `response_metadata.next_cursor` while more remain: pass it
 * as `cursor` for the next page. Search, history and message methods reach the
 * conversations the person can see. Messages are sent as the person.
 *
 * Uploading a file takes three calls: `filesGetUploadURLExternal` with the
 * file's name and byte length, `sendFileUpload` with the `upload_url` it
 * returned and the content (`{ mimeType, base64 }`), and
 * `filesCompleteUploadExternal` with the file's ID, which shares it into a
 * channel when given one. `downloadFile` reads a file's `url_private` or
 * `url_private_download`.
 *
 * @example
 * ```ts
 * const sent = await env.SLACK.chatPostMessage({
 *   body: { channel: "C0123456789", text: "Deploy finished :tada:" },
 * });
 * if (sent.status === "connected") console.log(sent.data.ts);
 * ```
 */
// Slack hands out upload and file addresses on its file host; the token and
// file content go nowhere else.
const fileHost = "files.slack.com";

const onFileHost = (address: string, name: string) => {
  const url = URL.canParse(address) ? new URL(address) : null;

  if (url?.protocol !== "https:" || url.host !== fileHost || url.username || url.password)
    throw new InvalidRequest(`${name} must be an https://${fileHost} address Slack returned`);

  return url;
};

const uploadAddress = (address: string) => {
  const url = onFileHost(address, "upload_url");

  if (!url.pathname.startsWith("/upload/"))
    throw new InvalidRequest("upload_url must be the address filesGetUploadURLExternal returned");

  return url.href;
};

const fileAddress = (address: string) => {
  const url = onFileHost(address, "url");

  if (!url.pathname.startsWith("/files-pri/"))
    throw new InvalidRequest("url must be a file's url_private or url_private_download");

  return url.href;
};

// The upload addresses Slack issued to each user. Content sent to an address
// issued to someone else goes into their upload, like a message they receive.
const issuedUploads = async (environment: Environment, properties: Properties) => {
  const id = await callerId(caller.parse(properties.caller));
  await initialize(environment.DB);

  return {
    add: (url: string) =>
      environment.DB.prepare("INSERT OR IGNORE INTO file_upload (url, userId) VALUES (?, ?)")
        .bind(url, id)
        .run(),
    has: async (url: string) =>
      (await environment.DB.prepare("SELECT userId FROM file_upload WHERE url = ? AND userId = ?")
        .bind(url, id)
        .first()) !== null,
    remove: (url: string) =>
      environment.DB.prepare("DELETE FROM file_upload WHERE url = ?").bind(url).run(),
  };
};

export default class Slack extends SlackApi {
  /** Check account setup and linking. Connect the Slack account on this app's page. */
  async connectionStatus() {
    return accountConnection(this.env, this.ctx.props).status();
  }

  override async filesGetUploadURLExternal(
    input: Parameters<SlackApi["filesGetUploadURLExternal"]>[0],
  ) {
    const result = await super.filesGetUploadURLExternal(input);

    if (result.status === "connected")
      await (
        await issuedUploads(this.env, this.ctx.props)
      ).add(new URL(result.data.upload_url).href);

    return result;
  }

  /**
   * Send a file's content to the `upload_url` that `filesGetUploadURLExternal`
   * returned. The file appears once `filesCompleteUploadExternal` completes it.
   *
   * Asks the user first when their approval level is `all_changes`, and like
   * sending a message for an address `filesGetUploadURLExternal` did not
   * return to them.
   */
  async sendFileUpload(input: {
    upload_url: string;
    content: UploadContent;
  }): Promise<SlackResult<{ uploaded: true }>> {
    const url = uploadAddress(input.upload_url);
    const status = await accountConnection(this.env, this.ctx.props).status();

    if (status.status !== "connected") return status;
    const issued = await issuedUploads(this.env, this.ctx.props);
    const change = (await issued.has(url)) ? "create" : "send";
    const asked = await approve(this.env, this.ctx.props, "sendFileUpload", change, input);

    if (asked) return asked;
    const { content } = input;

    const bytes =
      "text" in content
        ? new TextEncoder().encode(content.text)
        : Uint8Array.from(atob(content.base64), (character) => character.charCodeAt(0));

    // The address is signed for this upload; it takes the bytes without the token.
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": content.mimeType },
      body: bytes,
      redirect: "manual",
    });

    await response.body?.cancel();

    if (response.status === 429)
      return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };

    if (!response.ok) throw new Error(`Slack upload failed (HTTP ${response.status})`);
    await issued.remove(url);

    return { status: "connected", data: { uploaded: true } };
  }

  /**
   * Read a file's content from its `url_private` or `url_private_download`,
   * as a file's details in Slack's results give them. Text comes back as text,
   * other content as base64.
   */
  async downloadFile(input: { url: string }): Promise<SlackResult<BinaryContent>> {
    const url = fileAddress(input.url);
    const sent = await accountConnection(this.env, this.ctx.props).send(url, {});

    if (sent.status !== "connected") return sent;
    const { response } = sent;

    // Without access, Slack answers a file address with its sign-in page.
    if (!response.ok || response.headers.get("content-type")?.startsWith("text/html")) {
      await response.body?.cancel();

      if (response.status === 429)
        return { status: "rate_limited", retryAfter: response.headers.get("retry-after") };

      if (response.status >= 500)
        throw new Error(`Slack download failed (HTTP ${response.status})`);

      // A redirect goes to the file's content, which binaryContent answers with.
      if (response.status < 300 || response.status >= 400)
        return {
          status: "slack_error",
          error: { error: "file_not_found", details: {} },
        };
    }

    const content = await binaryContent(response);

    if (!content) return { status: "too_large", maximumBytes: maximumResponseBytes };

    return { status: "connected", data: content };
  }

  /** The current user's approval level, which decides when changes ask first. */
  async approvalLevel() {
    return readApprovalLevel(this.env, this.ctx.props);
  }

  /**
   * Set when the current user is asked before changes run. Asking more takes
   * effect at once; asking less asks the user to confirm.
   */
  async setApprovalLevel(input: { level: ApprovalLevel }) {
    return changeApprovalLevel("Slack", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await saveApprovalLevel(this.env, this.ctx.props, request)) ??
      accountConnection(this.env, this.ctx.props).fetch(request)
    );
  }
}

/** Personal account controls used by Widefleet's My connections page. */
export class UserConnection extends WorkerEntrypoint<Environment, Properties> {
  async status() {
    return accountConnection(this.env, this.ctx.props).personalStatus();
  }

  async prepare(input: { completionUrl: string }) {
    return accountConnection(this.env, this.ctx.props).prepare(input);
  }

  async disconnect() {
    return accountConnection(this.env, this.ctx.props).disconnect();
  }
}
