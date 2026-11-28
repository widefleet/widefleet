// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type HubSpot from "../src/app.ts";

declare const hubspot: HubSpot;

export const examples = async () => {
  const found = await hubspot.searchContacts({
    body: {
      filterGroups: [
        { filters: [{ propertyName: "email", operator: "EQ", value: "ada@example.com" }] },
      ],
      properties: ["firstname", "email"],
      sorts: [],
      limit: 10,
      after: "0",
    },
  });

  if (found.status === "connected")
    for (const contact of found.data.results) {
      const id: string = contact.id;
      const firstname: string | null | undefined = contact.properties["firstname"];
      void [id, firstname];
    }

  const page = await hubspot.listDeals({ limit: 50, properties: ["dealname", "amount"] });

  if (page.status === "connected") void page.data.paging?.next?.after;

  // @ts-expect-error A contact needs its ID.
  await hubspot.getContact({});
  const filter = { propertyName: "email", operator: "LIKE" } as const;
  await hubspot.searchContacts({
    body: {
      // @ts-expect-error Search operators are HubSpot's.
      filterGroups: [{ filters: [filter] }],
      properties: [],
      sorts: [],
      limit: 10,
      after: "0",
    },
  });

  const note = await hubspot.createNote({
    body: {
      properties: {
        hs_note_body: "Called about the renewal",
        hs_timestamp: "2026-11-28T10:00:00Z",
      },
      associations: [
        {
          to: { id: "501" },
          types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 202 }],
        },
      ],
    },
  });

  if (note.resultType === "input_required") void note.inputRequests.approve.message;

  if (note.status === "hubspot_error") void note.error.category;

  await hubspot.getObject({ objectType: "2-12345", objectId: "801" });
};
