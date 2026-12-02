// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type SharePoint from "../src/app.ts";

declare const sharepoint: SharePoint;

export const examples = async () => {
  const site = await sharepoint.getSite({ siteId: "contoso.sharepoint.com:/sites/sales:" });

  if (site.status === "connected" && site.data?.id) {
    const items = await sharepoint.listItems({
      siteId: site.data.id,
      listId: "Leads",
      $expand: ["fields"],
      $top: 50,
    });

    if (items.status === "connected")
      for (const item of items.data.value ?? []) {
        const id: string | null | undefined = item.id;
        void [id, item.fields];
      }

    const library = await sharepoint.getSiteDrive({ siteId: site.data.id });

    if (library.status === "connected" && library.data.id) {
      const content = await sharepoint.getContent({ driveId: library.data.id, driveItemId: "i" });

      if (content.status === "connected" && "downloadUrl" in content.data) {
        const url: string = content.data.downloadUrl;
        void url;
      }
    }
  }

  // @ts-expect-error List items need their site.
  await sharepoint.getItem({ listId: "l", listItemId: "1" });
  // @ts-expect-error Query options have Graph's types.
  await sharepoint.listItems({ siteId: "s", listId: "l", $top: "5" });

  const created = await sharepoint.createItem({
    siteId: "s",
    listId: "l",
    body: { fields: { Title: "Contoso" } },
  });

  if (created.resultType === "input_required") void created.inputRequests.approve.message;
};
