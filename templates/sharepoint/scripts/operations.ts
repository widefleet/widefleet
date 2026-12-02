// How the template generator offers SharePoint's operations of Microsoft Graph:
// sites and the sites a person follows, lists and their items, columns and
// content types, document libraries and their files, site pages with their
// sections and web parts, sharing, analytics, activities and long-running
// operations. Graph
// describes far more than SharePoint, so this file lists the operations the
// template offers, by operation ID, with their method names. Operations that
// change data name the change they make, which decides when they ask the user
// first (see src/approval.ts). Only additions that leave existing data as it
// was count as `create`; sharing counts as an update, and inviting people,
// which sends them an email, as `send`.
//
// Every method works with Sites.ReadWrite.All and Sites.Manage.All, which people
// consent to themselves. Not offered, because they need an administrator's
// consent for the whole organization: the term store, the organization's
// SharePoint settings, the applications a site grants access, and publishing
// content types from the content type hub. Not offered, because they cannot
// work with a person's token: listing all sites, listing sites across
// geographies and tracking site changes, which take an application token;
// SharePoint Embedded file storage containers, which take an application that
// owns a container type; and restoring deleted items and bundles, which only
// personal OneDrive accounts have. OneNote notebooks of a site belong to the
// OneNote API.

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source:
    "https://raw.githubusercontent.com/microsoftgraph/msgraph-metadata/master/openapi/v1.0/openapi.yaml",
  service: {
    name: "SharePoint",
    className: "SharePointApi",
    result: "SharePointResult",
    properties: "SharePointProperties",
    typePrefix: "microsoft.graph.",
  },
} as const;

export type Change = "create" | "update" | "delete" | "send";

// A site is addressed by its ID, which `siteId` also takes as `root` for the
// organization's root site, as a hostname such as `contoso.sharepoint.com`, as
// a hostname and path such as `contoso.sharepoint.com:/sites/hr:`, or as
// `{hostname},{site-collection-id},{web-id}`.
const site =
  "`siteId` takes a site's `id`, `root`, a hostname, or a hostname and path such as `contoso.sharepoint.com:/sites/hr:`.";

// The related entities `$expand` adds to results, and that Graph accepts inline
// when creating, such as a new list's columns or a new item's column values.
const webParts = ["microsoft.graph.textWebPart", "microsoft.graph.standardWebPart"];

// Graph rejects a change to an item that changed since its `eTag` was read.
const ifMatch = {
  ifMatch: {
    name: "If-Match",
    description:
      "The item's `eTag`. Graph changes nothing and answers 412 if the item changed since.",
  },
};

// Where a new web part goes among the others, which Graph's description leaves out.
const webPartIndex = [
  {
    name: "index",
    in: "query",
    description: "The position to insert the web part at among the others.",
    schema: { type: "integer" },
  },
];

export const navigation = {
  "microsoft.graph.site": {
    drive: ["microsoft.graph.drive"],
    drives: ["microsoft.graph.drive"],
    lists: ["microsoft.graph.list"],
    columns: ["microsoft.graph.columnDefinition"],
    contentTypes: ["microsoft.graph.contentType"],
    sites: ["microsoft.graph.site"],
  },
  "microsoft.graph.list": {
    columns: ["microsoft.graph.columnDefinition"],
    contentTypes: ["microsoft.graph.contentType"],
    items: ["microsoft.graph.listItem"],
    drive: ["microsoft.graph.drive"],
  },
  "microsoft.graph.listItem": {
    fields: ["microsoft.graph.fieldValueSet"],
    driveItem: ["microsoft.graph.driveItem"],
    versions: ["microsoft.graph.listItemVersion"],
  },
  "microsoft.graph.listItemVersion": { fields: ["microsoft.graph.fieldValueSet"] },
  "microsoft.graph.driveItem": { listItem: ["microsoft.graph.listItem"] },
  "microsoft.graph.contentType": {
    columns: ["microsoft.graph.columnDefinition"],
    base: ["microsoft.graph.contentType"],
  },
  "microsoft.graph.sitePage": {
    canvasLayout: ["microsoft.graph.canvasLayout"],
    webParts,
  },
  "microsoft.graph.canvasLayout": {
    horizontalSections: ["microsoft.graph.horizontalSection"],
    verticalSection: ["microsoft.graph.verticalSection"],
  },
  "microsoft.graph.horizontalSection": { columns: ["microsoft.graph.horizontalSectionColumn"] },
  "microsoft.graph.horizontalSectionColumn": { webparts: webParts },
  "microsoft.graph.verticalSection": { webparts: webParts },
  "microsoft.graph.itemAnalytics": {
    allTime: ["microsoft.graph.itemActivityStat"],
    lastSevenDays: ["microsoft.graph.itemActivityStat"],
  },
};

export const operations = {
  "me.user.GetUser": {
    name: "me",
    description: "Get the signed-in user, whose `id` `followSites` and `unfollowSites` take.",
  },

  // Sites
  "sites.site.ListSite": {
    name: "listSites",
    description: 'Search for sites by keyword, such as `search: "marketing"`.',
    // Graph searches sites with `search`, which its description leaves out.
    // A person's token cannot list sites without it.
    parameters: [
      {
        name: "search",
        in: "query",
        required: true,
        description: "Words the sites' names, descriptions or addresses contain.",
        schema: { type: "string" },
      },
    ],
  },
  "sites.site.GetSite": {
    name: "getSite",
    description: `Get a site. ${site}`,
  },
  "sites.ListSites": { name: "listSubsites" },
  "groups.GetSites": {
    name: "getGroupSite",
    description: 'Get a Microsoft 365 group\'s team site with `siteId: "root"`.',
  },
  "me.ListFollowedSites": { name: "listFollowedSites" },
  "users.user.followedSites.add": {
    name: "followSites",
    change: "create",
    description: "Follow sites. `userId` is the signed-in user's `id` from `me`.",
  },
  "users.user.followedSites.remove": {
    name: "unfollowSites",
    change: "delete",
    description: "Stop following sites. `userId` is the signed-in user's `id` from `me`.",
  },

  // Site analytics and operations
  "sites.analytics.GetAllTime": { name: "getSiteAllTimeAnalytics" },
  "sites.analytics.GetLastSevenDays": { name: "getSiteLastSevenDaysAnalytics" },
  "sites.site.getActivitiesByInterval-ad27": { name: "getSiteActivitiesByInterval" },
  "sites.ListOperations": { name: "listSiteOperations" },
  "sites.GetOperations": { name: "getSiteOperation" },

  // Document libraries
  "sites.GetDrive": {
    name: "getSiteDrive",
    description: `Get a site's default document library. ${site}`,
  },
  "sites.ListDrives": { name: "listSiteDrives" },
  "drives.drive.GetDrive": { name: "getDrive" },

  // Lists
  "sites.ListLists": { name: "listLists" },
  "sites.GetLists": {
    name: "getList",
    description:
      "Get a list by its ID or title. `$expand` can add its `columns` and `items(expand=fields)`.",
  },
  "sites.CreateLists": { name: "createList", change: "create" },
  // Graph's reference leaves these out; Graph serves both.
  "sites.UpdateLists": {
    name: "updateList",
    change: "update",
    description: "Change a list's name, description or other properties.",
  },
  "sites.DeleteLists": {
    name: "deleteList",
    change: "delete",
    description: "Delete a list with its items.",
  },
  "sites.lists.GetDrive": { name: "getListDrive" },
  "sites.lists.ListOperations": { name: "listListOperations" },
  "sites.lists.GetOperations": { name: "getListOperation" },
  "sites.lists.ListPermissions": { name: "listListPermissions" },
  "sites.lists.CreatePermissions": { name: "createListPermission", change: "update" },

  // List items
  "sites.lists.ListItems": {
    name: "listItems",
    description:
      'List a list\'s items. `$expand: ["fields"]` adds their column values, and `fields(select=Title,Status)` only the named ones. `$filter` on `fields/<column>` works on indexed columns.',
  },
  "sites.lists.GetItems": {
    name: "getItem",
    description:
      'Get a list item. `$expand: ["fields"]` adds its column values, and `fields(select=Title,Status)` only the named ones.',
  },
  "sites.lists.CreateItems": {
    name: "createItem",
    change: "create",
    description: "Create a list item with its column values in `fields`.",
  },
  "sites.lists.UpdateItems": { name: "updateItem", change: "update", headers: ifMatch },
  "sites.lists.items.UpdateFields": {
    name: "updateItemFields",
    change: "update",
    description: "Change a list item's column values. Columns left out keep their values.",
    headers: ifMatch,
  },
  "sites.lists.DeleteItems": { name: "deleteItem", change: "delete", headers: ifMatch },
  "sites.site.lists.list.items.delta-fa14": { name: "itemsDelta" },
  "sites.lists.items.GetDriveItem": { name: "getItemDriveItem" },
  "sites.lists.items.GetAnalytics": {
    name: "getItemAnalytics",
    description: 'Get a list item\'s view analytics. `$expand: ["allTime"]` adds the totals.',
  },
  "sites.site.lists.list.items.listItem.getActivitiesByInterval-ad27": {
    name: "getItemActivitiesByInterval",
  },
  "sites.lists.items.ListPermissions": { name: "listItemPermissions" },
  "sites.lists.items.CreatePermissions": { name: "createItemPermission", change: "update" },

  // List item versions
  "sites.lists.items.ListVersions": { name: "listItemVersions" },
  "sites.lists.items.GetVersions": { name: "getItemVersion" },
  "sites.site.lists.list.items.listItem.versions.listItemVersion.restoreVersion": {
    name: "restoreItemVersion",
    change: "update",
  },

  // Document set versions
  "sites.lists.items.ListDocumentSetVersions": { name: "listDocumentSetVersions" },
  "sites.lists.items.GetDocumentSetVersions": { name: "getDocumentSetVersion" },
  "sites.lists.items.CreateDocumentSetVersions": {
    name: "createDocumentSetVersion",
    change: "create",
  },
  "sites.site.lists.list.items.listItem.documentSetVersions.documentSetVersion.restore": {
    name: "restoreDocumentSetVersion",
    change: "update",
  },
  "sites.lists.items.DeleteDocumentSetVersions": {
    name: "deleteDocumentSetVersion",
    change: "delete",
  },

  // Site columns
  "sites.ListColumns": { name: "listSiteColumns" },
  "sites.GetColumns": { name: "getSiteColumn" },
  "sites.CreateColumns": { name: "createSiteColumn", change: "create" },
  "sites.UpdateColumns": { name: "updateSiteColumn", change: "update" },
  "sites.DeleteColumns": { name: "deleteSiteColumn", change: "delete" },

  // List columns
  "sites.lists.ListColumns": { name: "listListColumns" },
  "sites.lists.GetColumns": { name: "getListColumn" },
  "sites.lists.CreateColumns": { name: "createListColumn", change: "create" },
  "sites.lists.UpdateColumns": { name: "updateListColumn", change: "update" },
  "sites.lists.DeleteColumns": { name: "deleteListColumn", change: "delete" },

  // Site content types
  "sites.ListContentTypes": { name: "listSiteContentTypes" },
  "sites.GetContentTypes": { name: "getSiteContentType" },
  "sites.CreateContentTypes": { name: "createSiteContentType", change: "create" },
  "sites.UpdateContentTypes": { name: "updateSiteContentType", change: "update" },
  "sites.DeleteContentTypes": { name: "deleteSiteContentType", change: "delete" },
  "sites.contentTypes.ListColumns": { name: "listSiteContentTypeColumns" },
  "sites.contentTypes.GetColumns": { name: "getSiteContentTypeColumn" },
  "sites.contentTypes.CreateColumns": { name: "createSiteContentTypeColumn", change: "create" },
  "sites.contentTypes.UpdateColumns": { name: "updateSiteContentTypeColumn", change: "update" },
  "sites.contentTypes.DeleteColumns": { name: "deleteSiteContentTypeColumn", change: "delete" },
  "sites.site.getApplicableContentTypesForList": { name: "getApplicableContentTypesForList" },
  // Copies a file into the content type's default location in the site.
  "sites.site.contentTypes.contentType.copyToDefaultContentLocation": {
    name: "copyToDefaultContentLocation",
    change: "create",
  },

  // The content type hub
  "sites.site.contentTypes.contentType.associateWithHubSites": {
    name: "associateContentTypeWithHubSites",
    change: "update",
  },
  "sites.site.contentTypes.getCompatibleHubContentTypes": {
    name: "getCompatibleHubContentTypes",
  },
  // Adds the content type, or syncs a copy the site already has.
  "sites.site.contentTypes.addCopyFromContentTypeHub": {
    name: "addSiteContentTypeFromHub",
    change: "update",
  },

  // List content types
  "sites.lists.ListContentTypes": { name: "listListContentTypes" },
  "sites.lists.GetContentTypes": { name: "getListContentType" },
  "sites.lists.UpdateContentTypes": { name: "updateListContentType", change: "update" },
  "sites.lists.DeleteContentTypes": { name: "deleteListContentType", change: "delete" },
  "sites.lists.contentTypes.ListColumns": { name: "listListContentTypeColumns" },
  "sites.lists.contentTypes.GetColumns": { name: "getListContentTypeColumn" },
  "sites.lists.contentTypes.CreateColumns": {
    name: "createListContentTypeColumn",
    change: "create",
  },
  "sites.lists.contentTypes.UpdateColumns": {
    name: "updateListContentTypeColumn",
    change: "update",
  },
  "sites.lists.contentTypes.DeleteColumns": {
    name: "deleteListContentTypeColumn",
    change: "delete",
  },
  "sites.site.lists.list.contentTypes.addCopy": {
    name: "addListContentTypeCopy",
    change: "create",
  },
  "sites.site.lists.list.contentTypes.getCompatibleHubContentTypes": {
    name: "getCompatibleHubContentTypesForList",
  },
  "sites.site.lists.list.contentTypes.addCopyFromContentTypeHub": {
    name: "addListContentTypeFromHub",
    change: "update",
  },

  // Site pages
  "sites.ListPages": { name: "listPages" },
  "sites.GetPages": { name: "getPage" },
  "sites.ListPages.AsSitePage": { name: "listSitePages" },
  "sites.GetPages.AsSitePage": {
    name: "getSitePage",
    description: 'Get a site page. `$expand: ["canvasLayout"]` adds its sections and web parts.',
  },
  "sites.CreatePages": {
    name: "createPage",
    change: "create",
    body: ["microsoft.graph.sitePage"],
    result: ["microsoft.graph.sitePage"],
  },
  "sites.DeletePages": { name: "deletePage", change: "delete" },

  // Page sections and web parts
  "sites.pages.AsSitePage.canvasLayout.ListHorizontalSections": { name: "listHorizontalSections" },
  "sites.pages.AsSitePage.canvasLayout.GetHorizontalSections": { name: "getHorizontalSection" },
  "sites.pages.AsSitePage.canvasLayout.CreateHorizontalSections": {
    name: "createHorizontalSection",
    change: "create",
  },
  "sites.pages.AsSitePage.canvasLayout.UpdateHorizontalSections": {
    name: "updateHorizontalSection",
    change: "update",
  },
  "sites.pages.AsSitePage.canvasLayout.DeleteHorizontalSections": {
    name: "deleteHorizontalSection",
    change: "delete",
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.ListColumns": {
    name: "listHorizontalSectionColumns",
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.GetColumns": {
    name: "getHorizontalSectionColumn",
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.columns.ListWebparts": {
    name: "listColumnWebParts",
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.columns.GetWebparts": {
    name: "getColumnWebPart",
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.columns.CreateWebparts": {
    name: "createColumnWebPart",
    change: "create",
    body: webParts,
    result: webParts,
    parameters: webPartIndex,
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.columns.UpdateWebparts": {
    name: "updateColumnWebPart",
    change: "update",
    body: webParts,
    result: webParts,
  },
  "sites.pages.AsSitePage.canvasLayout.horizontalSections.columns.DeleteWebparts": {
    name: "deleteColumnWebPart",
    change: "delete",
  },
  "sites.pages.AsSitePage.canvasLayout.GetVerticalSection": { name: "getVerticalSection" },
  "sites.pages.AsSitePage.canvasLayout.UpdateVerticalSection": {
    name: "updateVerticalSection",
    change: "update",
  },
  "sites.pages.AsSitePage.canvasLayout.DeleteVerticalSection": {
    name: "deleteVerticalSection",
    change: "delete",
  },
  "sites.pages.AsSitePage.canvasLayout.verticalSection.ListWebparts": {
    name: "listVerticalSectionWebParts",
  },
  "sites.pages.AsSitePage.canvasLayout.verticalSection.GetWebparts": {
    name: "getVerticalSectionWebPart",
  },
  "sites.pages.AsSitePage.canvasLayout.verticalSection.CreateWebparts": {
    name: "createVerticalSectionWebPart",
    change: "create",
    body: webParts,
    result: webParts,
    parameters: webPartIndex,
  },
  "sites.pages.AsSitePage.canvasLayout.verticalSection.UpdateWebparts": {
    name: "updateVerticalSectionWebPart",
    change: "update",
    body: webParts,
    result: webParts,
  },
  "sites.pages.AsSitePage.canvasLayout.verticalSection.DeleteWebparts": {
    name: "deleteVerticalSectionWebPart",
    change: "delete",
  },
  "sites.pages.AsSitePage.ListWebParts": { name: "listWebParts" },
  "sites.pages.AsSitePage.GetWebParts": { name: "getWebPart" },
  "sites.pages.AsSitePage.UpdateWebParts": {
    name: "updateWebPart",
    change: "update",
    body: webParts,
    result: webParts,
  },
  "sites.pages.AsSitePage.DeleteWebParts": { name: "deleteWebPart", change: "delete" },

  // Files and folders
  "drives.GetRoot": { name: "getRoot" },
  "drives.GetItems": { name: "getDriveItem" },
  "drives.GetSpecial": {
    name: "getSpecialFolder",
    description: 'Get a special folder by its name, such as `driveItemId: "recordings"`.',
  },
  "drives.items.ListChildren": { name: "listChildren" },
  "drives.drive.search": { name: "searchDrive" },
  "drives.drive.items.driveItem.delta-fa14": {
    name: "driveDelta",
    description:
      'Track changes in a folder and everything below it, such as `driveItemId: "root"` for the whole library. Follow `@odata.nextLink` with `nextLink`; the last page\'s `@odata.deltaLink` returns later changes.',
  },
  "drives.items.CreateChildren": { name: "createChild", change: "create" },
  // Renames, moves or changes an item's metadata.
  "drives.UpdateItems": { name: "updateDriveItem", change: "update", headers: ifMatch },
  // Moves the item to the recycle bin.
  "drives.DeleteItems": { name: "deleteDriveItem", change: "delete", headers: ifMatch },
  "drives.drive.items.driveItem.permanentDelete": {
    name: "permanentlyDeleteDriveItem",
    change: "delete",
  },
  "drives.drive.items.driveItem.copy": { name: "copyDriveItem", change: "create" },
  "drives.items.GetListItem": { name: "getDriveItemListItem" },

  // Content
  "drives.GetItemsContent": { name: "getContent" },
  // Replaces the file's content.
  "drives.UpdateItemsContent": { name: "replaceContent", change: "update" },
  "drives.drive.items.driveItem.createUploadSession": {
    name: "createUploadSession",
    change: "update",
  },
  "drives.items.ListThumbnails": { name: "listThumbnails" },
  // Creates a short-lived address to embed a preview.
  "drives.drive.items.driveItem.preview": { name: "previewDriveItem", change: "create" },

  // Versions and check-out
  "drives.items.ListVersions": { name: "listDriveItemVersions" },
  "drives.items.GetVersions": { name: "getDriveItemVersion" },
  "drives.items.GetVersionsContent": { name: "getDriveItemVersionContent" },
  "drives.drive.items.driveItem.versions.driveItemVersion.restoreVersion": {
    name: "restoreDriveItemVersion",
    change: "update",
  },
  "drives.drive.items.driveItem.checkout": { name: "checkOut", change: "update" },
  "drives.drive.items.driveItem.checkin": { name: "checkIn", change: "update" },
  "drives.drive.items.driveItem.discardCheckout": { name: "discardCheckOut", change: "update" },

  // Sharing
  "drives.items.ListPermissions": { name: "listDriveItemPermissions" },
  "drives.items.GetPermissions": { name: "getDriveItemPermission" },
  "drives.items.CreatePermissions": { name: "createDriveItemPermission", change: "update" },
  // Makes the item reachable through a link.
  "drives.drive.items.driveItem.createLink": { name: "createLink", change: "update" },
  // Shares the item and, unless told otherwise, emails the people invited.
  "drives.drive.items.driveItem.invite": { name: "invite", change: "send" },
  "drives.items.UpdatePermissions": { name: "updateDriveItemPermission", change: "update" },
  "drives.items.DeletePermissions": { name: "deleteDriveItemPermission", change: "delete" },
  "drives.drive.items.driveItem.permissions.permission.revokeGrants": {
    name: "revokeGrants",
    change: "delete",
  },
  "shares.sharedDriveItem.GetSharedDriveItem": {
    name: "getShare",
    description:
      "Get a shared item by its share ID or by a sharing URL encoded as `u!` followed by the URL's unpadded base64url.",
  },
  "shares.GetDriveItem": { name: "getSharedDriveItem" },
  "shares.GetDriveItemContent": { name: "getSharedContent" },
  "shares.sharedDriveItem.permission.grant": { name: "grantShare", change: "update" },

  // Following
  "me.GetDrive": {
    name: "getMyDrive",
    description: "Get the signed-in person's OneDrive, whose `id` `listFollowing` takes.",
  },
  "drives.ListFollowing": {
    name: "listFollowing",
    description:
      "List the files the signed-in person follows, in any library. `driveId` is the `id` of their OneDrive from `getMyDrive`.",
  },
  "drives.drive.items.driveItem.follow": { name: "followDriveItem", change: "create" },
  "drives.drive.items.driveItem.unfollow": { name: "unfollowDriveItem", change: "delete" },

  // Labels
  "drives.items.GetRetentionLabel": { name: "getRetentionLabel" },
  // Applies a retention label, or locks or unlocks the record it makes.
  "drives.items.UpdateRetentionLabel": { name: "setRetentionLabel", change: "update" },
  "drives.items.DeleteRetentionLabel": { name: "removeRetentionLabel", change: "delete" },
  // Updates the item's label metadata from the file.
  "drives.drive.items.driveItem.extractSensitivityLabels": {
    name: "extractSensitivityLabels",
    change: "update",
  },
  // Microsoft bills this call, so it only works once the app registration's
  // owner enables metered APIs for it with an Azure subscription.
  "drives.drive.items.driveItem.assignSensitivityLabel": {
    name: "assignSensitivityLabel",
    change: "update",
    description:
      "Assign a sensitivity label to a file. Microsoft bills this call; it needs metered APIs enabled for the app registration.",
  },

  // File analytics
  "drives.items.analytics.GetAllTime": { name: "getDriveItemAllTimeAnalytics" },
  "drives.items.analytics.GetLastSevenDays": { name: "getDriveItemLastSevenDaysAnalytics" },
  "drives.drive.items.driveItem.getActivitiesByInterval-ad27": {
    name: "getDriveItemActivitiesByInterval",
  },
} satisfies Record<
  string,
  {
    name: string;
    change?: Change | "read";
    description?: string;
    body?: readonly string[];
    result?: readonly string[];
    parameters?: readonly object[];
    headers?: Record<string, { name: string; description: string }>;
  }
>;

// Graph serves these at the paths of described operations with methods its
// description leaves out.
export const undescribed = {
  updateSitePage: {
    operation: "sites.GetPages.AsSitePage",
    method: "patch",
    change: "update",
    description: "Change a site page's title, layout, header or other properties.",
    body: ["microsoft.graph.sitePage"],
    result: ["microsoft.graph.sitePage"],
  },
  createVerticalSection: {
    operation: "sites.pages.AsSitePage.canvasLayout.GetVerticalSection",
    method: "put",
    change: "create",
    description: "Add a vertical section to a site page.",
    body: ["microsoft.graph.verticalSection"],
    result: ["microsoft.graph.verticalSection"],
  },
  // Graph reads a web part's position with GET; its description says POST,
  // which Graph answers with 400.
  getWebPartPosition: {
    operation:
      "sites.site.pages.baseSitePage.microsoft.graph.sitePage.webParts.webPart.getPositionOfWebPart",
    method: "get",
    description: "Get a web part's position on a site page: its section, column and index.",
    result: ["microsoft.graph.webPartPosition"],
  },
  getColumnWebPartPosition: {
    operation:
      "sites.site.pages.baseSitePage.microsoft.graph.sitePage.canvasLayout.horizontalSections.horizontalSection.columns.horizontalSectionColumn.webparts.webPart.getPositionOfWebPart",
    method: "get",
    description: "Get the position of a web part in a horizontal section's column.",
    result: ["microsoft.graph.webPartPosition"],
  },
  getVerticalSectionWebPartPosition: {
    operation:
      "sites.site.pages.baseSitePage.microsoft.graph.sitePage.canvasLayout.verticalSection.webparts.webPart.getPositionOfWebPart",
    method: "get",
    description: "Get the position of a web part in a site page's vertical section.",
    result: ["microsoft.graph.webPartPosition"],
  },
  publishSitePage: {
    operation: "sites.GetPages.AsSitePage",
    method: "post",
    path: "/publish",
    change: "update",
    description: "Publish a site page's latest version, so everyone who can read the site sees it.",
  },
  getWebPartsByPosition: {
    operation: "sites.GetPages.AsSitePage",
    method: "get",
    path: "/getWebPartsByPosition",
    description:
      "Get the web parts at a position on a site page: in a horizontal section, its column and index, or in the vertical section.",
    parameters: [
      {
        name: "horizontalSectionId",
        in: "query",
        description: "The horizontal section the web parts are in.",
        schema: { type: "number" },
      },
      {
        name: "columnId",
        in: "query",
        description: "The column the web parts are in. Only works with `horizontalSectionId`.",
        schema: { type: "number" },
      },
      {
        name: "webPartIndex",
        in: "query",
        description:
          "The web part's index in its column or section. Only works with `columnId` or `isInVerticalSection`.",
        schema: { type: "number" },
      },
      {
        name: "isInVerticalSection",
        in: "query",
        description: "Whether the web parts are in the page's vertical section.",
        schema: { type: "boolean" },
      },
    ],
    result: ["microsoft.graph.webPartCollectionResponse"],
  },
  listListActivities: {
    operation: "sites.GetLists",
    method: "get",
    path: "/activities",
    description: "List the recent activities on a list and its items.",
    result: ["microsoft.graph.itemActivityCollectionResponse"],
    pageable: true,
  },
  listItemActivities: {
    operation: "sites.lists.GetItems",
    method: "get",
    path: "/activities",
    description: "List the recent activities on a list item.",
    result: ["microsoft.graph.itemActivityCollectionResponse"],
    pageable: true,
  },
  listDriveActivities: {
    operation: "drives.drive.GetDrive",
    method: "get",
    path: "/activities",
    description: "List the recent activities in a document library.",
    result: ["microsoft.graph.itemActivityCollectionResponse"],
    pageable: true,
  },
  listDriveItemActivities: {
    operation: "drives.GetItems",
    method: "get",
    path: "/activities",
    description: "List the recent activities on a file or folder.",
    result: ["microsoft.graph.itemActivityCollectionResponse"],
    pageable: true,
  },
  getSocketIo: {
    operation: "drives.GetRoot",
    method: "get",
    path: "/subscriptions/socketIo",
    description:
      "Get a socket.io address that notifies about changes in a document library, as they happen. Its `notificationUrl` is the address to connect to.",
    result: ["microsoft.graph.subscription"],
  },
} satisfies Record<
  string,
  {
    operation: string;
    method: "get" | "post" | "put" | "patch" | "delete";
    path?: string;
    change?: Change;
    description: string;
    body?: readonly string[];
    result?: readonly string[];
    parameters?: readonly object[];
    pageable?: boolean;
  }
>;

// Types Graph declares open, which its OpenAPI description leaves out: a list
// item's fields are the list's own columns, a drive item carries annotations
// such as `@microsoft.graph.downloadUrl` and `@microsoft.graph.conflictBehavior`,
// and a thumbnail set holds custom sizes such as `c300x400_crop`.
export const open = [
  "microsoft.graph.fieldValueSet",
  "microsoft.graph.driveItem",
  "microsoft.graph.thumbnailSet",
];

// A content type adds an existing site column by binding `sourceColumn`.
export const bindings = { "microsoft.graph.columnDefinition": ["sourceColumn"] };
