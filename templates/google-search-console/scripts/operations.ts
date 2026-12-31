// How the template generator offers each method of the Google Search Console API.
// Review this file when the generator reports a new or removed method.
//
// Every method that is not a GET is listed with the kind of change it makes,
// which decides when it asks the user first (see src/approval.ts), as `read`
// when it only reads, or with the reason it is not offered. Only additions that
// leave existing data and other owners untouched count as `create`; a sitemap
// changes what Google crawls for everyone who owns the property, so submitting
// one is an update. GET methods are offered unless listed.

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "discovery",
  source: "https://searchconsole.googleapis.com/$discovery/rest?version=v1",
  service: {
    name: "Google Search Console",
    className: "GoogleSearchConsoleApi",
    result: "GoogleSearchConsoleResult",
    properties: "GoogleSearchConsoleProperties",
  },
  // Method names lead with the resource, such as `sitemapsSubmit`; approval questions name
  // changes by their descriptions instead.
  actionLabels: "description",
} as const;

/**
 * The full Search Console scope: adding and removing properties and sitemaps
 * needs it, and every other method accepts it.
 */
export const scopes = ["https://www.googleapis.com/auth/webmasters"];

// Search Console's description lists the enum values of its older methods, for
// properties, sitemaps and search analytics, in capitals, such as `SITE_OWNER`.
// Those methods send and take the values their reference lists, such as
// `siteOwner`; URL inspection does use capitals. Values the reference leaves
// out keep the reference's spelling, and `..._UNSPECIFIED` is never sent.

const searchTypes = {
  WEB: "web",
  IMAGE: "image",
  VIDEO: "video",
  NEWS: "news",
  DISCOVER: "discover",
  GOOGLE_NEWS: "googleNews",
  WEB_MULTIMODAL: "webMultimodal",
};

const filterDimensions = {
  QUERY: "query",
  PAGE: "page",
  COUNTRY: "country",
  DEVICE: "device",
  SEARCH_APPEARANCE: "searchAppearance",
  BRANDED_CLASSIFICATION: "brandedClassification",
};

const aggregationTypes = {
  AUTO: "auto",
  BY_PROPERTY: "byProperty",
  BY_PAGE: "byPage",
  BY_NEWS_SHOWCASE_PANEL: "byNewsShowcasePanel",
};

/** The enum values the API uses, by the values its description lists. */
export const enumValues = {
  "WmxSite.permissionLevel": {
    SITE_PERMISSION_LEVEL_UNSPECIFIED: null,
    SITE_OWNER: "siteOwner",
    SITE_FULL_USER: "siteFullUser",
    SITE_RESTRICTED_USER: "siteRestrictedUser",
    SITE_UNVERIFIED_USER: "siteUnverifiedUser",
  },
  "WmxSitemap.type": {
    NOT_SITEMAP: "notSitemap",
    URL_LIST: "urlList",
    SITEMAP: "sitemap",
    RSS_FEED: "rssFeed",
    ATOM_FEED: "atomFeed",
    PATTERN_SITEMAP: "patternSitemap",
    OCEANFRONT: "oceanfront",
  },
  "WmxSitemapContent.type": {
    WEB: "web",
    IMAGE: "image",
    VIDEO: "video",
    NEWS: "news",
    MOBILE: "mobile",
    ANDROID_APP: "androidApp",
    PATTERN: "pattern",
    IOS_APP: "iosApp",
    DATA_FEED_ELEMENT: "dataFeedElement",
  },
  "SearchAnalyticsQueryRequest.type": searchTypes,
  "SearchAnalyticsQueryRequest.searchType": searchTypes,
  "SearchAnalyticsQueryRequest.dimensions": { DATE: "date", HOUR: "hour", ...filterDimensions },
  "SearchAnalyticsQueryRequest.dataState": {
    DATA_STATE_UNSPECIFIED: null,
    FINAL: "final",
    ALL: "all",
    HOURLY_ALL: "hourly_all",
  },
  "SearchAnalyticsQueryRequest.aggregationType": aggregationTypes,
  "SearchAnalyticsQueryResponse.responseAggregationType": aggregationTypes,
  "ApiDimensionFilterGroup.groupType": { AND: "and" },
  "ApiDimensionFilter.dimension": filterDimensions,
  // Filter lists match several values of only a country or device.
  "ApiDimensionFilterList.dimension": {
    ...filterDimensions,
    QUERY: null,
    PAGE: null,
    SEARCH_APPEARANCE: null,
    BRANDED_CLASSIFICATION: null,
  },
  "ApiDimensionFilter.operator": {
    EQUALS: "equals",
    NOT_EQUALS: "notEquals",
    CONTAINS: "contains",
    NOT_CONTAINS: "notContains",
    INCLUDING_REGEX: "includingRegex",
    EXCLUDING_REGEX: "excludingRegex",
  },
};

/** Why a method is not offered. */
export const reasons = {
  retired:
    "Google retired the Mobile-Friendly Test API in December 2023. The method stays in the API's description but no longer returns results.",
} as const;

type Hidden = { hidden: keyof typeof reasons };

export type Change = "create" | "update" | "delete" | "send";

export const operations = {
  "webmasters.searchanalytics.query": "read",
  "searchconsole.urlInspection.index.inspect": "read",
  // Adds a property to the user's account; Google lists it as unverified until
  // its ownership is verified.
  "webmasters.sites.add": "create",
  // Removes the property from the user's account.
  "webmasters.sites.delete": "delete",
  // Submits or resubmits a sitemap, which Google then crawls.
  "webmasters.sitemaps.submit": "update",
  "webmasters.sitemaps.delete": "delete",
  "searchconsole.urlTestingTools.mobileFriendlyTest.run": { hidden: "retired" },
} satisfies Record<string, Change | "read" | Hidden>;
