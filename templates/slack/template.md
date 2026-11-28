---
name: Slack
description: Read and send Slack messages, search, and work with channels, files, canvases and Lists through Slack's Web API, with typed results.
secretHelp:
  SLACK_CLIENT_ID: >-
    Open your app in [Slack's app settings](https://api.slack.com/apps) and copy the client ID under **Basic Information**.
  SLACK_CLIENT_SECRET: >-
    Use the client secret of the same app under **Basic Information** in [Slack's app settings](https://api.slack.com/apps).
---

Read and send messages, search, and work with channels, files, canvases, Lists,
reminders and user groups from your agents and apps. Each person connects their own
Slack account, and apps act as that person.

## Set up

1. In [Slack's app settings](https://api.slack.com/apps?new_app=1), choose **From a
   manifest**, pick your workspace and paste this manifest with your app's URL. You
   can change the redirect URL once the app is installed and its URL is known.

   ```yaml
   display_information:
     name: Widefleet
   oauth_config:
     redirect_urls:
       - https://YOUR-APP-URL/auth/callback/slack
     scopes:
       user:
         - bookmarks:read
         - bookmarks:write
         - calls:read
         - calls:write
         - canvases:read
         - canvases:write
         - channels:history
         - channels:read
         - channels:write
         - channels:write.invites
         - channels:write.topic
         - chat:write
         - dnd:read
         - dnd:write
         - emoji:read
         - files:read
         - files:write
         - groups:history
         - groups:read
         - groups:write
         - groups:write.invites
         - groups:write.topic
         - hosting:read
         - im:history
         - im:read
         - im:write
         - im:write.topic
         - lists:read
         - lists:write
         - mpim:history
         - mpim:read
         - mpim:write
         - mpim:write.topic
         - pins:read
         - pins:write
         - reactions:read
         - reactions:write
         - reminders:read
         - reminders:write
         - remote_files:read
         - remote_files:share
         - search:read
         - search:read.files
         - search:read.im
         - search:read.mpim
         - search:read.private
         - search:read.public
         - search:read.users
         - skills:read
         - skills:write
         - stars:read
         - stars:write
         - team.billing:read
         - team.preferences:read
         - team:read
         - tokens.basic
         - usergroups:read
         - usergroups:write
         - users.profile:read
         - users.profile:write
         - users:read
         - users:read.email
         - users:write
   settings:
     org_deploy_enabled: false
     socket_mode_enabled: false
     token_rotation_enabled: false
   ```

2. Under **Basic Information**, copy the client ID and secret.
3. Enter them as `SLACK_CLIENT_ID` and `SLACK_CLIENT_SECRET` and install the template.

Then open the app and connect your Slack account. If your workspace approves apps,
an admin approves the app once.

## Use it

Ask your agent, for example "Summarize what happened in #launch today". To call it
from your own app, connect it from the app's directory:

```sh
widefleet connect slack --as SLACK
```

Each Web API method is a method of the same name in camel case, such as
`conversationsHistory` for `conversations.history` and `chatPostMessage` for
`chat.postMessage`. `sendFileUpload` and `downloadFile` send and read file content.
See [using a template
app](https://widefleet.com/docs/guides/app-templates#use-from-agents-and-apps) for
calls, approvals and results.
