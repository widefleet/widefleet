// Compiled by `pnpm typecheck`: the results a consuming app sees for typed selections.
import type GoogleSearchConsole from "../src/app.ts";

declare const searchConsole: GoogleSearchConsole;

export const selections = async () => {
  const sites = await searchConsole.sitesList({}, { siteEntry: { siteUrl: true } });

  if (sites.status === "connected") {
    const site: string | undefined = sites.data.siteEntry?.[0]?.siteUrl;
    // @ts-expect-error Not selected.
    void sites.data.siteEntry?.[0]?.permissionLevel;
    void site;
  }

  // @ts-expect-error A site has no such field.
  await searchConsole.sitesGet({ siteUrl: "sc-domain:example.com" }, { notAField: true });
  // @ts-expect-error A related object needs a nested selection.
  await searchConsole.sitesList({}, { siteEntry: true });
  // @ts-expect-error The sitemap's URL is required.
  await searchConsole.sitemapsGet({ siteUrl: "sc-domain:example.com" }, { path: true });
  await searchConsole.searchanalyticsQuery(
    {
      siteUrl: "sc-domain:example.com",
      // @ts-expect-error Dimensions have fixed choices.
      body: { startDate: "2026-11-01", endDate: "2026-11-27", dimensions: ["KEYWORD"] },
    },
    { rows: { clicks: true } },
  );

  // Adding, submitting and removing return no data.
  const submitted = await searchConsole.sitemapsSubmit({
    siteUrl: "sc-domain:example.com",
    feedpath: "https://example.com/sitemap.xml",
  });

  if (submitted.status === "connected") {
    const nothing: null = submitted.data;
    void nothing;
  }

  if (submitted.resultType === "input_required") void submitted.inputRequests.approve.message;
};
