import { WorkerEntrypoint } from "cloudflare:workers";
import { SharePointApi } from "./api.ts";
import type { ApprovalLevel } from "./approval.ts";
import { changeApprovalLevel, readApprovalLevel, approvalPageRequest } from "./approval-methods.ts";
import { accountConnection } from "./connection.ts";
import type { Environment, Properties } from "./context.ts";

/**
 * Use SharePoint through Microsoft Graph with the current user's account: sites,
 * lists and their items, columns and content types, document libraries and
 * their files, site pages and sharing. Each
 * offered Graph operation is a method. Reading never asks; methods that create,
 * change, delete or share ask the user first according to their approval level.
 *
 * @remarks
 * `siteId` takes a site's `id`, `root` for the organization's root site, a
 * hostname such as `contoso.sharepoint.com`, or a hostname and path such as
 * `contoso.sharepoint.com:/sites/hr:`. `listSites` searches with `search`. Lists
 * take their ID or title.
 *
 * A list item's column values are in `fields`: `listItems` and `getItem` return
 * them with `$expand: ["fields"]`, `createItem` takes them as `fields`, and
 * `updateItemFields` changes the ones it names.
 *
 * A document library is a drive: `getSiteDrive` and `listSiteDrives` return its
 * `id` as `driveId`, and `root` names its top folder. `getContent` returns a
 * temporary `downloadUrl` that grants file access: open it in the browser and
 * keep it out of logs. `replaceContent` uploads a file's content as text or
 * base64; for large files, `createUploadSession` returns an upload address.
 *
 * Graph's query options keep their names, such as `$select`, `$top`, `$filter`
 * and `$orderby`. A list with more items carries `@odata.nextLink`: pass it as
 * `nextLink` to the same method to read the next page. `itemsDelta` and
 * `driveDelta` answer with `@odata.deltaLink`, which `nextLink` also takes to
 * read later changes.
 *
 * @example
 * ```ts
 * const site = await env.SHAREPOINT.getSite({ siteId: "contoso.sharepoint.com:/sites/sales:" });
 * if (site.status === "connected" && site.data?.id) {
 *   const items = await env.SHAREPOINT.listItems({
 *     siteId: site.data.id,
 *     listId: "Leads",
 *     $expand: ["fields(select=Title,Status)"],
 *     $top: 50,
 *   });
 *   if (items.status === "connected") {
 *     for (const item of items.data.value ?? []) console.log(item.fields);
 *   }
 *
 *   await env.SHAREPOINT.createItem({
 *     siteId: site.data.id,
 *     listId: "Leads",
 *     body: { fields: { Title: "Contoso", Status: "New" } },
 *   });
 * }
 * ```
 */
export default class SharePoint extends SharePointApi {
  /** Check account setup and linking. Connect the Microsoft account on this app's page. */
  async connectionStatus() {
    return accountConnection(this.env, this.ctx.props).status();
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
    return changeApprovalLevel("SharePoint", this.env, this.ctx.props, input);
  }

  override async fetch(request: Request) {
    return (
      (await approvalPageRequest(this.env, this.ctx.props, request)) ??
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
