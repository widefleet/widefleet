// Compiled by `pnpm typecheck`: the results a consuming app sees.
import type Jira from "../src/app.ts";

declare const jira: Jira;

export const examples = async () => {
  const sites = await jira.listSites();

  if (sites.status !== "connected") return;
  const cloudId = sites.data[0]?.id ?? "";

  const found = await jira.searchAndReconsileIssuesUsingJql({
    cloudId,
    jql: "project = WF",
    fields: ["summary"],
  });

  if (found.status === "connected") {
    for (const issue of found.data.issues ?? []) {
      const key: string | undefined = issue.key;
      void key;
    }

    const next = found.data.nextPageToken;

    if (next) await jira.searchAndReconsileIssuesUsingJql({ cloudId, nextPageToken: next });
  }

  if (found.status === "jira_error") void found.error.body;

  // Jira Software's field lists take field names.
  await jira.getAgileIssue({ cloudId, issueIdOrKey: "WF-1", fields: ["summary"] });

  // @ts-expect-error Every method needs the site's cloud ID.
  await jira.getIssue({ issueIdOrKey: "WF-1" });
  // @ts-expect-error Query parameters have Jira's types.
  await jira.getAllBoards({ cloudId, maxResults: "5" });

  const created = await jira.createIssue({
    cloudId,
    body: { fields: { project: { key: "WF" }, summary: "Notes" } },
  });

  if (created.resultType === "input_required") void created.inputRequests.approve.message;
};
