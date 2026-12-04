---
name: Jira
description: Work with Jira issues, projects, boards, sprints and settings through Jira's REST API, with typed results.
---

Search, create and change issues, comments, attachments and worklogs, plan with
boards, sprints, epics and the backlog, and manage projects, workflows, fields
and permissions from your agents and apps. Each person connects their own
Atlassian account and picks the Jira site to connect.

## Set up

Install the template, open the app and connect your Atlassian account.

If the app asks for `JIRA_CLIENT_ID` and `JIRA_CLIENT_SECRET`, your installation
uses your own Atlassian OAuth 2.0 app:

1. In Atlassian's [developer console](https://developer.atlassian.com/console/myapps/),
   create an **OAuth 2.0 integration** with the **account-level grant**, so a
   person who adds another site keeps the sites they connected before.
2. Under **Permissions**, add the **Jira API** with every classic scope, the
   **User identity API**, and the Jira Software granular scopes for boards
   (`read`, `write` and their `.admin` variants, `delete:board-scope.admin`),
   sprints (`read`, `write`, `delete`), epics and issues (`read`, `write`),
   with `read:issue-details:jira`, `read:jql:jira` and `read:project:jira`.
3. Under **Authorization**, set the callback URL to
   `https://YOUR-APP-HOST/auth/callback/atlassian`.
4. Under **Distribution**, turn on sharing, so people outside your developer
   account can connect.
5. Under **Settings**, copy the client ID and secret and save them as
   `JIRA_CLIENT_ID` and `JIRA_CLIENT_SECRET` on the app's **Secrets** page.

## Use it

Ask your agent, for example "Create a bug in WEB for the broken login link". To
call it from your own app, connect it from the app's directory:

```sh
widefleet connect jira --as JIRA
```

Each operation of Jira's REST API is a method, such as
`searchAndReconsileIssuesUsingJql`, `createIssue`, `doTransition` and
`moveIssuesToSprintAndRank`. Every method takes the site's `cloudId`, which
`listSites` returns. Jira's permissions decide what each person may see and
change. See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.
