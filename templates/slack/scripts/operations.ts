// How the template generator offers Slack's Web API for the person who
// connects their account: conversations and messages, search, files, canvases,
// Lists, bookmarks, pins, reactions, reminders, Do Not Disturb,
// user groups, users and profiles, Calls, Slackbot skills, featured workflows
// and the workspace's information. This file lists the methods the template
// offers, by Slack's method name; each becomes the method of the same name in
// camel case, such as `chatPostMessage` for `chat.postMessage`. Methods that
// change data name the change they make, which decides when they ask the user
// first (see src/approval.ts). Only additions that leave existing data as it
// was count as `create`; messages and invitations other people receive are
// `send`.
//
// Not offered, because they cannot work with the person's user token:
// - methods only bot, app-level or configuration tokens may call, such as
//   `assistant.threads.*`, `chat.startStream`, `apps.datastore.*`,
//   `apps.manifest.*`, `agents.*` and `conversations.inviteShared`;
// - `admin.*` and the team logs, which need admin scopes that only an
//   Enterprise organization's admins grant when installing an app for the
//   whole organization; requesting them would keep everyone else from
//   connecting;
// - methods that answer events or interactions the app receives, which a
//   person's connection never does: `views.*`, `dialog.open`, `chat.unfurl`,
//   `entity.*`, `functions.*` and `apps.user.connection.*`;
// - `openid.connect.userInfo` and `users.identity`, whose Sign in with Slack
//   scopes Slack never grants together with other scopes;
// - the OAuth and token methods, `auth.revoke`, `apps.uninstall` and
//   `rtm.*`, which the template uses itself, take the client's credentials or
//   serve classic apps;
// - `apps.icon.set`, which takes a configuration scope, and
//   `apps.activities.list`, which takes a workflow app's service token;
// - `migration.exchange`, whose scope `tokens.basic` Slack refuses as a user
//   scope in an app's manifest;
// - methods Slack retired: `files.upload` on November 12, 2025, `stars.*`,
//   whose saved items people no longer see since Later replaced them, and
//   `users.setActive`, which does nothing.
import { download, index } from "./openapi.ts";

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source: index,
  service: {
    name: "Slack",
    className: "SlackApi",
    result: "SlackResult",
    properties: "SlackProperties",
  },
} as const;

// Slack publishes its reference one method per page.
export { download };

export type Change = "create" | "update" | "delete" | "send";

/** The offered methods, by Slack's name, with the change each makes. */
const offered = {
  // Identity and the workspace
  "api.test": "read",
  "auth.test": "read",
  "auth.teams.list": "read",
  "bots.info": null,
  "team.info": null,
  "team.billing.info": "read",
  "team.preferences.list": "read",
  "team.profile.get": null,
  "emoji.list": null,

  // Conversations
  "conversations.list": null,
  "conversations.info": null,
  "conversations.history": null,
  "conversations.replies": null,
  "conversations.members": null,
  "conversations.create": "create",
  "conversations.open": "create",
  "conversations.join": "update",
  "conversations.leave": "update",
  "conversations.invite": "send",
  "conversations.kick": "update",
  "conversations.rename": "update",
  "conversations.setPurpose": "update",
  "conversations.setTopic": "update",
  "conversations.mark": "update",
  "conversations.close": "update",
  "conversations.archive": "update",
  "conversations.unarchive": "update",
  "conversations.canvases.create": "create",
  "users.conversations": null,

  // Messages
  "chat.postMessage": "send",
  "chat.postEphemeral": "send",
  "chat.meMessage": "send",
  "chat.scheduleMessage": "send",
  "chat.update": "update",
  "chat.delete": "delete",
  "chat.deleteScheduledMessage": "delete",
  "chat.scheduledMessages.list": "read",
  "chat.getPermalink": null,
  "blocks.validate": "read",

  // Search
  "search.all": null,
  "search.messages": null,
  "search.files": null,
  "assistant.search.context": "read",
  "assistant.search.info": "read",

  // Files; uploads get an address, send the file there and complete it.
  "files.list": null,
  "files.info": null,
  "files.getUploadURLExternal": "create",
  "files.completeUploadExternal": "send",
  "files.delete": "delete",
  "files.comments.delete": "delete",
  "files.sharedPublicURL": "update",
  "files.revokePublicURL": "update",
  "files.remote.list": null,
  "files.remote.info": null,
  // Slack serves it as GET, but it posts the file into channels.
  "files.remote.share": "send",

  // Canvases
  "canvases.create": "create",
  "canvases.edit": "update",
  "canvases.delete": "delete",
  "canvases.getContent": "read",
  "canvases.sections.lookup": "read",
  "canvases.access.set": "update",
  "canvases.access.delete": "update",

  // Lists
  "slackLists.create": "create",
  "slackLists.update": "update",
  "slackLists.access.set": "update",
  "slackLists.access.delete": "update",
  "slackLists.download.start": "read",
  "slackLists.download.get": "read",
  "slackLists.items.list": "read",
  "slackLists.items.info": "read",
  "slackLists.items.create": "create",
  "slackLists.items.update": "update",
  "slackLists.items.delete": "delete",
  "slackLists.items.deleteMultiple": "delete",

  // Bookmarks, pins and reactions
  "bookmarks.list": "read",
  "bookmarks.add": "create",
  "bookmarks.edit": "update",
  "bookmarks.remove": "delete",
  "pins.list": null,
  "pins.add": "create",
  "pins.remove": "delete",
  "reactions.get": null,
  "reactions.list": null,
  "reactions.add": "create",
  "reactions.remove": "delete",

  // Reminders and Do Not Disturb
  "reminders.list": null,
  "reminders.info": null,
  "reminders.add": "create",
  "reminders.complete": "update",
  "reminders.delete": "delete",
  "dnd.info": null,
  "dnd.teamInfo": null,
  "dnd.setSnooze": "update",
  "dnd.endSnooze": "update",
  "dnd.endDnd": "update",

  // User groups
  "usergroups.list": null,
  "usergroups.users.list": null,
  "usergroups.create": "create",
  "usergroups.update": "update",
  "usergroups.users.update": "update",
  "usergroups.disable": "update",
  "usergroups.enable": "update",

  // Users and profiles
  "users.list": null,
  "users.info": null,
  "users.lookupByEmail": null,
  "users.getPresence": null,
  "users.profile.get": null,
  "users.profile.set": "update",
  "users.setPresence": "update",
  "users.setPhoto": "update",
  // Slack serves it as GET, but it removes the photo.
  "users.deletePhoto": "delete",

  // Calls registered from another calling service
  "calls.add": "create",
  "calls.info": "read",
  "calls.update": "update",
  "calls.end": "update",
  "calls.participants.add": "update",
  "calls.participants.remove": "update",

  // Slackbot skills
  "slackbot.skills.list": "read",
  "slackbot.skills.info": "read",
  "slackbot.skills.create": "create",
  "slackbot.skills.update": "update",
  "slackbot.skills.delete": "delete",
  "slackbot.skills.library.add": "update",
  "slackbot.skills.library.remove": "update",

  // Featured workflows of channels
  "workflows.featured.list": "read",
  "workflows.featured.add": "create",
  "workflows.featured.set": "update",
  "workflows.featured.remove": "delete",
} satisfies Record<string, Change | "read" | null>;

/** A method's name in camel case, such as `chatPostMessage` for `chat.postMessage`. */
const methodName = (slack: string) =>
  slack.replace(/\.(\w)/g, (_, first: string) => first.toUpperCase());

export const operations = Object.fromEntries(
  Object.entries(offered).map(([slack, change]) => [
    slack,
    change ? { name: methodName(slack), change } : { name: methodName(slack) },
  ]),
);
