// The objects Slack's method reference names but does not define, such as a
// message, a conversation or a user, as OpenAPI schemas. They follow Slack's
// object reference (https://docs.slack.dev/reference/objects) and the fields
// its method examples show. Objects Slack keeps adding fields to allow others,
// and objects Slack does not describe take any JSON.
export const objects = {
  user_id: {
    type: "string",
    description: "A user ID. User IDs begin with `U` or `W`; treat the value as opaque.",
  },
  channel: {
    type: "string",
    description:
      "A conversation ID: a public or private channel, a direct message (begins with `D`), or a multi-person direct message. Private channels created before March 2021 begin with `G`.",
  },
  channel_id: {
    type: "string",
    description: "A channel (conversation) ID.",
  },
  channel_or_group_id: {
    type: "string",
    description:
      "A channel ID, or the ID of a private channel created before March 2021 (legacy group, begins with `G`).",
  },
  workspace_id: {
    type: "string",
    description: "A workspace (team) ID. Workspace IDs begin with `T`.",
  },
  team_id: {
    type: "string",
    description: "A workspace (team) ID. Workspace IDs begin with `T`.",
  },
  enterprise_id: {
    type: "string",
    description: "An Enterprise organization ID. Enterprise organization IDs begin with `E`.",
  },
  enterprise_user_id: {
    type: "string",
    description:
      "An Enterprise user ID: a user ID that represents the user across all workspaces in an Enterprise organization. Begins with `U` or `W`.",
  },
  app_id: {
    type: "string",
    description: "An app ID. App IDs typically begin with `A`.",
  },
  file_id: {
    type: "string",
    description: "A file ID. Canvases and Lists are files and use file IDs.",
  },
  subteam_id: {
    type: "string",
    description: "A user group (subteam) ID.",
  },
  bot_id: {
    type: "string",
    description: "A bot ID. Bot IDs begin with `B`.",
  },
  dm_id: {
    type: "string",
    description: "A direct message (IM) conversation ID. DM IDs begin with `D`.",
  },
  group_id: {
    type: "string",
    description:
      "ID of a private channel created before March 2021 (legacy group). These IDs begin with `G`.",
  },
  list_record_id: {
    type: "string",
    description: "A List item (record, row) ID.",
  },
  ts: {
    type: "string",
    description:
      "A Slack message timestamp, a string such as `1503435956.000247`. It is unique per channel and identifies a message within it.",
  },
  date: {
    type: "string",
    description: "A calendar day as `YYYY-MM-DD` in UTC.",
    format: "date",
  },
  invite_id: {
    type: "string",
    description: "A Slack Connect shared channel invite ID.",
  },
  conversation: {
    type: "object",
    description:
      "A channel-like conversation: public or private channel, direct message, multi-person direct message, or huddle. Fields depend on the conversation type.",
    properties: {
      has_pins: {
        type: "boolean",
        description: "Whether a channel has pinned items.",
      },
      is_archived: {
        type: "boolean",
        description: "Indicates a conversation is archived, frozen in time.",
      },
      is_channel: {
        type: "boolean",
        description:
          "Indicates whether a conversation is a channel. Private channels created before March 2021 (with IDs that begin with `G`) will return `false`, and `is_group` will be `true` instead. Use `is_private` to determine whether a channel is private or public.",
      },
      is_channel_agent_enabled: {
        type: "boolean",
        description: "Whether a channel agent is enabled for this channel.",
      },
      is_ext_shared: {
        type: "boolean",
        description:
          "Indicates whether a conversation is part of a Shared Channel with a remote organization. Your app should make sure the data it shares in such a channel is appropriate for both workspaces. `is_shared` will also be `true`.",
      },
      is_ext_ws_shared: {
        type: "boolean",
        description: "Whether the channel is shared on an external workspace.",
      },
      is_file: {
        type: "boolean",
        description: "Whether this is a file channel.",
      },
      is_frozen: {
        type: "boolean",
        description:
          "Whether the conversation is frozen (e.g. a disconnected Slack Connect channel becomes a read-only frozen copy on the away-team side).",
      },
      is_general: {
        type: "boolean",
        description:
          'Means the channel is the workspace\'s "general" discussion channel (even if it may not be named `#general`). That might be important to your app because almost every user is a member.',
      },
      is_group: {
        type: "boolean",
        description:
          "Means the channel is a private channel created before March 2021. `is_private` will also be `true`.",
      },
      is_im: {
        type: "boolean",
        description:
          "Means the conversation is a direct message between two distinguished individuals or a user and a bot. `is_private` will also be `true`.",
      },
      is_member: {
        type: "boolean",
        description:
          "Indicates whether the user, bot user or Slack app associated with the token making the API call is itself a member of the conversation.",
      },
      is_non_threadable: {
        type: "boolean",
        description: "Indicates if threads are disabled on this conversation.",
      },
      is_open: {
        type: "boolean",
        description: "Whether a DM is open; this field is DM/MPIM-specific.",
      },
      is_mpim: {
        type: "boolean",
        description:
          "Represents an unnamed private conversation between multiple users. `is_private` will also be `true`.",
      },
      is_org_default: {
        type: "boolean",
        description:
          "Whether this conversation is an org-wide default channel, meaning it is shared with all workspaces in the Enterprise org (all new members are automatically added).",
      },
      is_org_mandatory: {
        type: "boolean",
        description:
          "Whether this conversation is a mandatory channel for all members in the Enterprise org. Members cannot leave mandatory channels.",
      },
      is_org_shared: {
        type: "boolean",
        description:
          "Indicates whether this shared channel is shared between Enterprise organization workspaces within the same organization. It's a little different from (_externally_) shared channels, yet `is_shared` will be `true`.",
      },
      is_pending_ext_shared: {
        type: "boolean",
        description:
          "Means the conversation is ready to become an `is_ext_shared` channel, but needs some kind of approval or sign off first. Best to treat it as if it were a shared channel, even if it traverses only one workspace.",
      },
      is_private: {
        type: "boolean",
        description:
          "Means the conversation is privileged between two or more members. Ensure that you meet their privacy expectations.",
      },
      is_read_only: {
        type: "boolean",
        description:
          "Means the conversation can't be written to by the user performing the API call.",
      },
      is_shared: {
        type: "boolean",
        description:
          "Means the conversation is in some way shared between multiple workspaces. Look for `is_ext_shared` and `is_org_shared` to learn which kind it is, and if that matters, act accordingly.",
      },
      is_starred: {
        type: "boolean",
        description: "Whether the user has starred this channel.",
      },
      is_thread_only: {
        type: "boolean",
        description:
          "Means the conversation can't be written to by the user performing the API call, except to reply to messages in the channel.",
      },
      num_members: {
        type: "integer",
        description:
          "The number of members in the conversation. `num_members` may not make an appearance in the response for conversation types like DMs, where the number of members is constant.",
      },
      connected_team_ids: {
        type: "array",
        items: {
          $ref: "#/components/schemas/team_id",
        },
        description: "Connected external team IDs.",
      },
      context_team_id: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "The ID of the workspace the conversation is within.",
      },
      conversation_host_id: {
        type: "string",
        description:
          "Appears on shared channel objects and indicates the \"host\" of the shared channel. The value may contain a workspace's ID (beginning with `T`) _or_ an Enterprise organization's ID (beginning with `E`).",
      },
      created: {
        type: "integer",
        description: "Timestamp, in seconds, of when the conversation was created.",
      },
      creator: {
        type: "string",
        description: "The ID of the member that created this conversation.",
      },
      enterprise_id: {
        type: "string",
        description: "The Enterprise organization ID.",
      },
      frozen_reason: {
        type: "string",
        description: "Reason the channel is frozen (when `is_frozen` is `true`).",
      },
      internal_team_ids: {
        type: "array",
        items: {
          $ref: "#/components/schemas/workspace_id",
        },
        description: "Internal team IDs for shared channels.",
      },
      is_moved: {
        type: "integer",
        description: "Timestamp when the channel was moved (Enterprise orgs).",
      },
      name: {
        type: "string",
        description:
          "Indicates the name of the channel-like thing, without a leading hash sign. Don't get too attached to that name; it may change — instead, when working with channel-like things, focus on their IDs, their type, and the team/workspace they belong to.",
      },
      name_normalized: {
        type: "string",
        description: "The normalized version of the channel name.",
      },
      parent_conversation: {
        type: "string",
        description: "The parent conversation ID, or null if there is none.",
        nullable: true,
      },
      pending_connected_team_ids: {
        type: "array",
        items: {
          $ref: "#/components/schemas/workspace_id",
        },
        description: "Pending connected team IDs.",
      },
      pending_shared: {
        type: "array",
        items: {
          $ref: "#/components/schemas/workspace_id",
        },
        description: "Pending shared workspace IDs.",
      },
      previous_names: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Previous names the channel has had.",
      },
      purpose: {
        type: "object",
        properties: {
          value: {
            type: "string",
          },
          creator: {
            type: "string",
            description: "User ID of the member who set it.",
          },
          last_set: {
            type: "integer",
            description: "Unix timestamp of when it was last set.",
          },
        },
        additionalProperties: true,
        description: "The conversation purpose.",
      },
      retention_duration: {
        type: "integer",
        description:
          "The custom message retention duration for this conversation, in days. Only present when a custom retention policy has been set (via the `admin.conversations.setCustomRetention` method). When absent, the workspace or org default retention policy applies.",
      },
      shared_team_ids: {
        type: "array",
        items: {
          $ref: "#/components/schemas/workspace_id",
        },
        description: "IDs of workspaces the channel is shared with.",
      },
      topic: {
        type: "object",
        properties: {
          value: {
            type: "string",
          },
          creator: {
            type: "string",
            description: "User ID of the member who set it.",
          },
          last_set: {
            type: "integer",
            description: "Unix timestamp of when it was last set.",
          },
        },
        additionalProperties: true,
        description: "The conversation topic.",
      },
      unlinked: {
        type: "integer",
        description: "Whether the channel was previously shared then disconnected.",
      },
      updated: {
        type: "integer",
        description:
          'The timestamp, in milliseconds (not seconds like `created`), when the channel settings were updated — for example, the "topic" or "description" of the channel changed.',
      },
      use_case: {
        type: "string",
        description: "Channel use-case classification.",
      },
      user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "The other user's ID (DM-specific).",
      },
      last_read: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description:
          "The timestamp of the last message the calling user has read in this conversation.",
      },
      unread_count: {
        type: "integer",
        description: "A full count of visible messages that the calling user has yet to read.",
      },
      unread_count_display: {
        type: "integer",
        description:
          "A count of messages that the calling user has yet to read that matter to them (excludes things like join/leave messages).",
      },
      latest: {
        anyOf: [
          {
            $ref: "#/components/schemas/message",
          },
          {
            type: "string",
          },
        ],
        nullable: true,
        description:
          "The latest message in the conversation. Examples return a message object or null.",
      },
      properties: {
        type: "object",
        description: "Additional channel properties; fields appear depending on context.",
        properties: {
          canvas: {
            type: "object",
            description: "The channel canvas.",
            properties: {
              file_id: {
                $ref: "#/components/schemas/file_id",
              },
              is_empty: {
                type: "boolean",
              },
              quip_thread_id: {
                type: "string",
              },
            },
            additionalProperties: true,
          },
          tabs: {
            type: "array",
            items: {
              type: "object",
              properties: {
                id: {
                  type: "string",
                },
                label: {
                  type: "string",
                },
                type: {
                  type: "string",
                  description:
                    "Tab type, for example `list`, `canvas`, `files`, `bookmarks`, `folder`, `pins`, `workflows`, `channel_canvas`.",
                },
                data: {
                  type: "object",
                  additionalProperties: true,
                },
                is_disabled: {
                  type: "boolean",
                },
              },
              additionalProperties: true,
            },
            description: "List of channel tabs.",
          },
          posting_restricted_to: {
            type: "object",
            description:
              "An object comprised of three arrays: `subteam`, `type`, and `user`, each offering a different way to restrict who can post in the channel.",
            properties: {
              subteam: {
                type: "array",
                items: {
                  type: "string",
                },
              },
              type: {
                type: "array",
                items: {
                  type: "string",
                },
              },
              user: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/user_id",
                },
              },
            },
            additionalProperties: true,
          },
          threads_restricted_to: {
            type: "object",
            description:
              "An object comprised of three arrays: `subteam`, `type`, and `user`, each offering a different way to restrict who can post in threads in the channel.",
            properties: {
              subteam: {
                type: "array",
                items: {
                  type: "string",
                },
              },
              type: {
                type: "array",
                items: {
                  type: "string",
                },
              },
              user: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/user_id",
                },
              },
            },
            additionalProperties: true,
          },
          at_channel_restricted: {
            type: "boolean",
            description: "Indicates if the `@channel` mention is restricted.",
          },
          at_here_restricted: {
            type: "boolean",
            description: "Indicates if the `@here` mention is restricted.",
          },
          auto_open_tab_id: {
            type: "string",
            description: "Indicates which tab in the channel auto opens.",
          },
          channel_solutions: {
            type: "object",
            additionalProperties: true,
            description:
              "Properties for channel solutions: `workflow_trigger_ids`, `workflow_workflow_ids`, `canvas_ids`, `list_ids`.",
          },
          channel_workflows: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: true,
            },
            description: "An array of workflows in the channel.",
          },
          crm: {
            type: "object",
            additionalProperties: true,
            description: "Properties for Slack CRM.",
          },
          default_tab_id: {
            type: "string",
            description: "Indicates which tab in the channel is the default.",
          },
          huddles: {
            type: "object",
            additionalProperties: true,
            description: "Properties for huddles for the channel the huddle occurred in.",
          },
          huddles_restricted: {
            type: "boolean",
            description: "Indicates if huddles are restricted.",
          },
          meeting_notes: {
            type: "object",
            additionalProperties: true,
            description: "Properties for channel meeting notes.",
          },
          membership_limit: {
            type: "integer",
            description: "Limit of users in channel.",
          },
          record_channel: {
            type: "object",
            additionalProperties: true,
            description: "Properties for Salesforce channels.",
          },
          sharing_disabled: {
            type: "boolean",
            description: "Indicates if sharing is disabled.",
          },
          who_can_manage_channel_agent: {
            type: "string",
            enum: ["everyone", "channel_managers"],
            description:
              "Controls who can configure, add, or remove a channel agent for this conversation. Possible values: `everyone`, `channel_managers`.",
          },
          workflow: {
            type: "object",
            additionalProperties: true,
            description:
              "Properties for a workflow; currently contains one field, `primary_workflow_url`. These channel objects are not the same object type as those for private channels created before March 2021, which are considered group objects.",
          },
        },
        additionalProperties: true,
      },
      accepted_user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "The user ID of the user who accepted a shared channel invite.",
      },
      id: {
        type: "string",
        description: "The conversation ID.",
      },
      is_global_shared: {
        type: "boolean",
        description: "Whether the channel is shared across an entire Enterprise Grid org.",
      },
      members: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "User IDs of the members of the conversation.",
      },
      priority: {
        type: "number",
        description: "Sort priority of the channel in the user's sidebar.",
      },
      parent_group: {
        allOf: [
          {
            $ref: "#/components/schemas/group_id",
          },
        ],
        description: "ID of the parent group (for nested private channels).",
      },
      is_deleted: {
        type: "boolean",
        description: "Whether the private channel has been deleted.",
      },
      has_barrier: {
        type: "boolean",
        description: "Whether an information barrier applies to this DM.",
      },
      is_migrating: {
        type: "boolean",
        description: "Whether the DM is currently being migrated.",
      },
      is_user_deleted: {
        type: "boolean",
        description: "`true` if the other user's account has been disabled.",
      },
      locale: {
        type: "string",
        description: "Locale setting for the DM.",
      },
      pin_count: {
        type: "integer",
        description: "Number of pinned items.",
      },
      target_user_id: {
        type: "string",
        description: "User ID of the other participant in the DM.",
      },
      display_counts: {
        type: "object",
        additionalProperties: true,
        description: "Display and guest counts (`display_counts`, `guest_counts`).",
      },
      shares: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description:
          "Share details (each has `team`, `user`, `is_active`, optional `accepted_user`).",
      },
      timezone_count: {
        type: "integer",
        description: "Number of timezones across members.",
      },
      version: {
        type: "integer",
        description: "Version number of the conversation object.",
      },
    },
    additionalProperties: true,
  },
  message: {
    type: "object",
    description: "A message in a conversation. Fields depend on the message subtype.",
    properties: {
      type: {
        type: "string",
        description: "Always `message`.",
      },
      subtype: {
        type: "string",
        description:
          "Message subtype, for example `bot_message`, `channel_join`, `file_share`, `me_message`, `thread_broadcast`. Absent for plain user messages.",
      },
      ts: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description: "Unique (per-channel) timestamp of the message.",
      },
      user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "ID of the user who sent the message.",
      },
      text: {
        type: "string",
        description: "The message text.",
      },
      blocks: {
        allOf: [
          {
            $ref: "#/components/schemas/blocks",
          },
        ],
        description: "Block Kit blocks of the message.",
      },
      attachments: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "Secondary (legacy) attachments of the message.",
      },
      files: {
        type: "array",
        items: {
          $ref: "#/components/schemas/file",
        },
        description: "Files shared with the message.",
      },
      upload: {
        type: "boolean",
        description: "Whether the files were uploaded with this message.",
      },
      display_as_bot: {
        type: "boolean",
      },
      edited: {
        type: "object",
        description:
          "Present if the message was edited after posting: the editor and the edit timestamp.",
        properties: {
          user: {
            $ref: "#/components/schemas/user_id",
          },
          ts: {
            $ref: "#/components/schemas/ts",
          },
        },
        additionalProperties: true,
      },
      channel: {
        allOf: [
          {
            $ref: "#/components/schemas/channel",
          },
        ],
        description: "ID of the channel, private group or DM channel the message is posted in.",
      },
      team: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "Workspace ID of the message.",
      },
      thread_ts: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description: "Timestamp of the parent message of the thread this message belongs to.",
      },
      reply_count: {
        type: "integer",
        description: "Number of replies in the thread.",
      },
      reply_users_count: {
        type: "integer",
        description: "Number of distinct users who replied in the thread.",
      },
      reply_users: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "IDs of users who replied in the thread.",
      },
      latest_reply: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description: "Timestamp of the latest reply in the thread.",
      },
      replies: {
        type: "array",
        items: {
          type: "object",
          properties: {
            user: {
              $ref: "#/components/schemas/user_id",
            },
            ts: {
              $ref: "#/components/schemas/ts",
            },
          },
          additionalProperties: true,
        },
        description: "Replies in the thread (user and timestamp).",
      },
      parent_user_id: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "ID of the user who posted the thread parent message.",
      },
      is_locked: {
        type: "boolean",
        description: "Whether the thread is locked.",
      },
      subscribed: {
        type: "boolean",
        description: "Whether the calling user is subscribed to the thread.",
      },
      last_read: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description: "Timestamp of the last reply the calling user has read in the thread.",
      },
      unread_count: {
        type: "integer",
        description: "Number of thread replies the calling user has not read.",
      },
      root: {
        allOf: [
          {
            $ref: "#/components/schemas/message",
          },
        ],
        description: "For `thread_broadcast` messages: the thread parent message.",
      },
      bot_id: {
        type: "string",
        description: "ID of the bot that posted the message.",
        nullable: true,
      },
      bot_profile: {
        type: "object",
        additionalProperties: true,
        description:
          "Profile of the bot that sent the message; with `bot_id`, marks messages sent by a bot.",
      },
      app_id: {
        allOf: [
          {
            $ref: "#/components/schemas/app_id",
          },
        ],
        description: "ID of the app that posted the message.",
      },
      username: {
        type: "string",
        description:
          "Username that overrides the default bot username; present on some bot messages.",
      },
      icons: {
        type: "object",
        description: "Icons that override the default bot icon; present on some bot messages.",
        properties: {
          emoji: {
            type: "string",
          },
        },
        additionalProperties: true,
      },
      client_msg_id: {
        type: "string",
        description: "Client-generated message ID.",
      },
      reactions: {
        type: "array",
        items: {
          type: "object",
          description: "A reaction added to the item.",
          properties: {
            name: {
              type: "string",
              description: "Name of the reaction emoji.",
            },
            count: {
              type: "integer",
              description:
                "Count of all users who made this reaction; may be greater than the length of `users`.",
            },
            users: {
              type: "array",
              items: {
                $ref: "#/components/schemas/user_id",
              },
              description:
                "A possibly incomplete list of users who added this reaction. The calling user is always included if they reacted.",
            },
          },
          additionalProperties: true,
        },
        description: "Reactions added to the message. Present only if there are reactions.",
      },
      is_starred: {
        type: "boolean",
        description: "Present and true if the calling user has starred the message.",
      },
      pinned_to: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description: "IDs of channels in which the message is currently pinned.",
      },
      permalink: {
        type: "string",
        description: "Permanent URL of the message.",
      },
      metadata: {
        type: "object",
        description: "Message metadata attached by an app.",
        properties: {
          event_type: {
            type: "string",
          },
          event_payload: {
            type: "object",
            additionalProperties: true,
          },
        },
        additionalProperties: true,
      },
      hidden: {
        type: "boolean",
        description:
          "Present for hidden subtypes (for example `message_deleted`); such messages should not be displayed.",
      },
      deleted_ts: {
        allOf: [
          {
            $ref: "#/components/schemas/ts",
          },
        ],
        description: "For `message_deleted`: timestamp of the deleted message.",
      },
      event_ts: {
        $ref: "#/components/schemas/ts",
      },
      inviter: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "For `channel_join`: the user who invited the joining member.",
      },
      name: {
        type: "string",
        description: "For `channel_name`/`group_name`: the new name.",
      },
      old_name: {
        type: "string",
        description: "For `channel_name`/`group_name`: the previous name.",
      },
      topic: {
        type: "string",
        description: "For `channel_topic`: the new topic.",
      },
      purpose: {
        type: "string",
        description: "For `channel_purpose`: the new purpose.",
      },
      item_type: {
        type: "string",
        description: "For `pinned_item`/`unpinned_item`: type of the pinned item.",
      },
      item: {
        type: "object",
        additionalProperties: true,
        description: "For `pinned_item`/`unpinned_item`: the pinned item.",
      },
      assistant_app_thread: {
        type: "object",
        description: "For `assistant_app_thread`: the app assistant thread.",
        properties: {
          title: {
            type: "string",
          },
          title_blocks: {
            type: "array",
            items: {
              type: "object",
              required: ["type"],
              properties: {
                type: {
                  type: "string",
                  description: "The block type.",
                },
              },
              additionalProperties: true,
            },
          },
          artifacts: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: true,
            },
          },
        },
        additionalProperties: true,
      },
      room: {
        type: "object",
        additionalProperties: true,
        description: "For `huddle_thread`: the huddle (call room) details.",
      },
      no_notifications: {
        type: "boolean",
      },
    },
    additionalProperties: true,
  },
  file: {
    type: "object",
    description:
      "A file shared with a workspace. Canvases and Lists are files too. Fields depend on the file type.",
    properties: {
      ai_generated: {
        type: "boolean",
        description: "Whether the file was AI-generated.",
      },
      bot_id: {
        type: "string",
        description: "ID of the bot that uploaded the file.",
      },
      bot_user_id: {
        type: "string",
        description: "Bot user ID associated with the file.",
      },
      channels: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description: "IDs of channels the file is currently shared in.",
      },
      created: {
        type: "integer",
        description: "A Unix timestamp representing when the file was created.",
      },
      editable: {
        type: "boolean",
        description: "Indicates whether files are stored in editable mode.",
      },
      edit_link: {
        type: "string",
        description:
          "Only present for posts and snippets and is the page at which the file can be edited.",
      },
      external_id: {
        type: "string",
        description: "ID of the file in an external system.",
      },
      external_type: {
        type: "string",
        description:
          'Indicates what kind of external file it is; possible values: `""`, `gdrive`, `dropbox`, `box`, `onedrive`, `app`, `undefined`, `salesforce`.',
      },
      external_url: {
        type: "string",
        nullable: true,
        description: "URL of the file in an external system.",
      },
      filetype: {
        type: "string",
        description:
          "The file's type. Note the `mimetype` and `filetype` properties do not have a 1-to-1 mapping, as multiple different files types (`html`, `js`, etc.) share the same mime type.",
      },
      groups: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description:
          "IDs of private groups the file is shared in (only those the caller is a member of).",
      },
      id: {
        allOf: [
          {
            $ref: "#/components/schemas/file_id",
          },
        ],
        description: "The ID of the file object.",
      },
      ims: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description:
          "IDs of direct message channels the file is shared in (only those the caller is a member of).",
      },
      initial_comment: {
        allOf: [
          {
            $ref: "#/components/schemas/comment",
          },
        ],
        description:
          "A comment from the file uploader, set only when the uploader commented at upload time.",
      },
      is_external: {
        type: "boolean",
        description:
          "Indicates whether or not the master copy of a file is stored outside Slack. If `is_external` is `true`, `url_private` points to the externally hosted master file. Never send Slack credentials to that URL; refer to Downloading files.",
      },
      is_public: {
        type: "boolean",
        description: "Will be `true` if the file is public.",
      },
      is_starred: {
        type: "boolean",
        description:
          "Will be `true` if the calling user has starred the file, else it will be omitted.",
      },
      mimetype: {
        type: "string",
        description: "The file's mimetype.",
      },
      mode: {
        type: "string",
        description:
          "One of `hosted`, `external`, `snippet` or `post` (examples also show `list` and `file_access`).",
      },
      name: {
        type: "string",
        description: "Name of the file; may be null for unnamed files.",
        nullable: true,
      },
      num_stars: {
        type: "integer",
        description:
          "Contains the number of users who have starred this file. Will not be present if no users have starred it.",
      },
      permalink: {
        type: "string",
        description:
          "Points to a single page for the file containing details, comments, and a download link. If the file is available to the public, a `permalink_public` URL points to the public file itself.",
      },
      pinned_to: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description: "IDs of channels in which the file is currently pinned.",
      },
      pretty_type: {
        type: "string",
        description: "A human-readable version of the type.",
      },
      public_url_shared: {
        type: "boolean",
        description: "Will be `true` if the file's public URL has been shared.",
      },
      reactions: {
        type: "array",
        items: {
          type: "object",
          description: "A reaction added to the item.",
          properties: {
            name: {
              type: "string",
              description: "Name of the reaction emoji.",
            },
            count: {
              type: "integer",
              description:
                "Count of all users who made this reaction; may be greater than the length of `users`.",
            },
            users: {
              type: "array",
              items: {
                $ref: "#/components/schemas/user_id",
              },
              description:
                "A possibly incomplete list of users who added this reaction. The calling user is always included if they reacted.",
            },
          },
          additionalProperties: true,
        },
        description:
          "Contains any reactions that have been added to the file. Gives information about the type of reaction, the total number of users who added that reaction, and a (possibly incomplete) list of users who have added that reaction to the file. The users array in the `reactions` property may not always contain all users that have reacted (we limit it, and the quantity might change); however, `count` will always represent the count of all users who made that reaction (i.e., it may be greater than `users.length`). If the authenticated user has a given reaction then they are guaranteed to appear in the `users` array regardless of whether `count` is greater than `users.length` or not.",
      },
      size: {
        type: "integer",
        description:
          "The filesize in bytes. Snippets are limited to a maximum file size of 1 megabyte.",
      },
      state: {
        type: "string",
        nullable: true,
        description: "Current file state.",
      },
      subtype: {
        type: "string",
        description: "File subtype.",
      },
      timestamp: {
        type: "integer",
        nullable: true,
        description:
          "A deprecated property that is provided only for backwards compatibility with older clients.",
      },
      title: {
        type: "string",
        description: "Title of the file.",
      },
      updated: {
        type: "integer",
        description: "For Post filetypes only; a Unix timestamp of when the Post was last edited.",
      },
      user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "The ID of the user who created the object.",
      },
      access: {
        type: "string",
        description: "Access level of the file.",
      },
      dm_mpdm_users_with_file_access: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "DM/MPDM users with file access (each has `user_id`, `access`).",
      },
      external_workspaces_with_read_access: {
        type: "array",
        items: {
          $ref: "#/components/schemas/team_id",
        },
        description:
          "External workspaces/Slack Connect spaces this file is pinned to that the viewer is a member of.",
      },
      file_access: {
        type: "string",
        description: 'File access level (e.g. "`check_file_info`" for Slack Connect files).',
      },
      has_more_shares: {
        type: "boolean",
        description: "Whether there are additional shares not returned.",
      },
      is_restricted_sharing_enabled: {
        type: "boolean",
        description: "Whether restricted sharing is enabled.",
      },
      last_read: {
        type: "integer",
        description: "Unix timestamp of when the file was last read.",
      },
      most_recent_access_request_ts: {
        type: "integer",
        description: "Unix timestamp of the most recent access request.",
      },
      org_or_workspace_access: {
        type: "string",
        description: "Organization or workspace access level.",
      },
      private_channels_with_file_access_count: {
        type: "integer",
        description: "Count of private channels with access to this file.",
      },
      private_external_workspaces_with_read_access_count: {
        type: "integer",
        description: "Count of external workspaces with access that the viewer is not a member of.",
      },
      restriction_type: {
        type: "integer",
        enum: [0, 1],
        description: "`0` = no restrictions, `1` = DSA restricted.",
      },
      skipped_shares: {
        type: "boolean",
        description: "Whether some shares were skipped in the response.",
      },
      source_team: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "Team where the file originated.",
      },
      teams_shared_with: {
        type: "array",
        items: {
          $ref: "#/components/schemas/team_id",
        },
        description: "Teams the file is shared with.",
      },
      user_team: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "Team of the user who created the file.",
      },
      ai_skill_example_prompts: {
        type: "array",
        items: {
          type: "string",
        },
        description: "AI-generated example prompts that trigger this skill.",
      },
      ai_skill_library_count: {
        type: "integer",
        description: "Number of users who added this skill to their library.",
      },
      ai_skill_usage_count: {
        type: "integer",
        description: "Total times this skill has been loaded across all users.",
      },
      ai_summary: {
        type: "object",
        additionalProperties: true,
        description: "AI-generated file summary.",
      },
      excluded_from_slack_ai: {
        type: "boolean",
        description: "Whether the file is excluded from Slack AI.",
      },
      is_ai_suggested: {
        type: "boolean",
        description: "Whether the file was suggested by AI.",
      },
      is_skill: {
        type: "boolean",
        description: "Whether this canvas is a Slackbot AI skill.",
      },
      skill_description: {
        type: "string",
        description: "Description of what this skill does.",
      },
      aac: {
        type: "string",
        description: "URL to AAC audio.",
      },
      acc: {
        type: "string",
        description: "URL to ACC audio.",
      },
      audio_wave_samples: {
        type: "array",
        items: {
          type: "integer",
        },
        description: "Audio waveform sample data.",
      },
      duration_ms: {
        type: "integer",
        description: "Duration of audio/video in milliseconds.",
      },
      hls: {
        type: "string",
        description: "URL to HLS video stream.",
      },
      hls_embed: {
        type: "string",
        description: "URL to HLS embed stream.",
      },
      hls_preview: {
        type: "string",
        description: "URL to HLS preview stream.",
      },
      is_transcription_region_supported: {
        type: "boolean",
        description: "Whether transcription is supported for this file.",
      },
      media_display_type: {
        type: "string",
        description: "How the media should be displayed.",
      },
      media_progress: {
        type: "object",
        additionalProperties: true,
        description: "Media playback progress tracking.",
      },
      mp4: {
        type: "string",
        description: "URL to MP4 video.",
      },
      mp4_low: {
        type: "string",
        description: "URL to low-bitrate MP4 video.",
      },
      vtt: {
        type: "string",
        description: "WebVTT subtitle/caption content.",
      },
      canvas_agent_creator_id: {
        type: "string",
        description: "AI agent ID that created the canvas.",
      },
      canvas_creator_id: {
        type: "string",
        description: "User ID of the canvas creator.",
      },
      canvas_default_agent_id: {
        type: "string",
        description: "Default AI agent ID for the canvas.",
      },
      canvas_metadata: {
        type: "object",
        additionalProperties: true,
        description: "Canvas metadata (contains `originating_huddle_id`, `items`).",
      },
      canvas_printing_enabled: {
        type: "boolean",
        description: "Whether canvas printing org pref is enabled.",
      },
      canvas_readtime: {
        type: "number",
        description: "Approximate read time for canvas content.",
      },
      is_channel_space: {
        type: "boolean",
        description: "Whether the file is a channel space canvas.",
      },
      linked_channel_id: {
        type: "string",
        description: "Channel ID this canvas is linked to.",
      },
      source_canvas_id: {
        allOf: [
          {
            $ref: "#/components/schemas/file_id",
          },
        ],
        description: "Source canvas ID if this canvas was duplicated.",
      },
      team_pref_version_history_enabled: {
        type: "boolean",
        nullable: true,
        description: "Whether version history team pref is enabled.",
      },
      title_blocks: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "Structured title blocks for canvases.",
      },
      canvas_template_mode: {
        type: "string",
        description:
          "Template publication status: `draft`, `published`, `sales_draft`, `sales_published` or `solutions_published`.",
      },
      is_global_template: {
        type: "boolean",
        description: "Whether this is a global template.",
      },
      is_org_visible: {
        type: "boolean",
        description: "Whether the template is visible to the org.",
      },
      template_conversion_ts: {
        type: "integer",
        nullable: true,
        description: "Unix timestamp of template conversion.",
      },
      template_converter_id: {
        type: "string",
        nullable: true,
        description: "User who converted the template.",
      },
      template_description: {
        type: "string",
        description: "Template description.",
      },
      template_icon: {
        type: "string",
        description: "Template icon.",
      },
      template_locale: {
        type: "string",
        description: "Template locale.",
      },
      template_name: {
        type: "string",
        description: "Template name.",
      },
      template_title: {
        type: "string",
        description: "Template title.",
      },
      can_toggle_canvas_lock: {
        type: "boolean",
        nullable: true,
        description: "Whether the viewer can toggle the canvas lock.",
      },
      edit_timestamp: {
        type: "integer",
        nullable: true,
        description: "Unix timestamp of last edit.",
      },
      editor: {
        type: "string",
        nullable: true,
        description: "Current editor of the file.",
      },
      editors: {
        type: "array",
        items: {
          type: "string",
        },
        description: "List of canvas editor user IDs.",
      },
      editors_count: {
        type: "integer",
        nullable: true,
        description: "Number of editors.",
      },
      is_locked: {
        type: "boolean",
        description: "Whether the file is locked.",
      },
      last_editor: {
        type: "string",
        nullable: true,
        description: "Last user to edit the file.",
      },
      non_owner_editable: {
        type: "boolean",
        nullable: true,
        description: "Whether non-owners can edit the file.",
      },
      show_badge: {
        type: "boolean",
        description: "Whether to show an editor badge.",
      },
      attachments: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description:
          "Email attachments (each has `filename`, `size`, `mimetype`, `url`, `slack_file_id`, etc.).",
      },
      cc: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "CC recipients.",
      },
      email_security: {
        type: "object",
        additionalProperties: true,
        description: "Email security info (contains `has_valid_dmarc`).",
      },
      from: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "Email sender(s).",
      },
      headers: {
        type: "object",
        additionalProperties: true,
        description: "Raw email headers.",
      },
      inline_attachment_count: {
        type: "integer",
        description: "Number of inline email attachments.",
      },
      meeting_metadata: {
        type: "object",
        additionalProperties: true,
        description:
          "Meeting metadata extracted from calendar invites (contains `meeting_object_id`, `meeting_provider`, `title`, `description`, etc.).",
      },
      office_pdf: {
        type: "string",
        description: "URL to Office document PDF conversion.",
      },
      original_attachment_count: {
        type: "integer",
        description: "Original number of email attachments.",
      },
      sent_to_self: {
        type: "boolean",
        description: "Whether the email was sent to the user's own address.",
      },
      simplified_html: {
        type: "string",
        description: "Simplified HTML version of the email.",
      },
      subject: {
        type: "string",
        description: "Email subject line.",
      },
      to: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "Email recipients (each has `address`, `name`, `original`, `slack_user_id`).",
      },
      date_delete: {
        type: "integer",
        description: "Unix timestamp of file deletion.",
      },
      is_archived: {
        type: "boolean",
        description: "Whether the file is archived.",
      },
      is_deleted: {
        type: "boolean",
        description: "Whether the file has been deleted.",
      },
      is_hidden_by_limit: {
        type: "integer",
        description: "Whether the file is hidden due to a limit.",
      },
      is_legally_held: {
        type: "boolean",
        description: "Whether the file is under a legal hold.",
      },
      is_tombstoned: {
        type: "boolean",
        description: "Whether the file has been tombstoned.",
      },
      migrated_id: {
        type: "string",
        description: "ID of the file after migration.",
      },
      update_notification: {
        type: "integer",
        nullable: true,
        description: "Unix timestamp of update notification.",
      },
      list_csv_download_url: {
        type: "string",
        description: "URL to download the list as CSV.",
      },
      list_limits: {
        type: "object",
        additionalProperties: true,
        description:
          "For Lists: counts of rows, columns, views and archived items, and their limits.",
      },
      list_metadata: {
        allOf: [
          {
            $ref: "#/components/schemas/list_metadata",
          },
        ],
        description: "For Lists: the List schema, views and subtask schema.",
      },
      list_records: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "List row/record data.",
      },
      list_template_localization_status: {
        type: "string",
        description: "Localization status of the list template.",
      },
      list_template_mode: {
        type: "object",
        additionalProperties: true,
        description: "List template publication status.",
      },
      list_template_type: {
        type: "object",
        additionalProperties: true,
        description: "List template type.",
      },
      todos: {
        type: "object",
        additionalProperties: true,
        description: "List todo message attachment data.",
      },
      actions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "File actions (each has `ts`, `event_type`).",
      },
      favorites: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description:
          "Favorites collections containing this file (each has `collection_id`, `collection_name`, `position`).",
      },
      pinned_info: {
        type: "object",
        additionalProperties: true,
        description: "Detailed pinning information.",
      },
      saved: {
        type: "object",
        additionalProperties: true,
        description: "Saved/bookmarked message reference.",
      },
      alt_text_highlights: {
        type: "string",
        description: "Alt text with search highlighting markers.",
      },
      alt_txt: {
        type: "string",
        description: "Alternative text for image files.",
      },
      annotation_count: {
        type: "integer",
        description: "Number of annotations on the file.",
      },
      contents: {
        type: "string",
        description: "Full file contents.",
      },
      contents_extracts: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Content extracts from the file.",
      },
      contents_highlight: {
        type: "string",
        description: "File contents with search highlighting.",
      },
      file_contents_hl: {
        type: "object",
        additionalProperties: true,
        description: "File contents with highlighting (contains `lines` array).",
      },
      formatted: {
        type: "string",
        description: "Formatted content.",
      },
      has_more: {
        type: "boolean",
        description: "Whether more content is available.",
      },
      path_to_root: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Path hierarchy to root.",
      },
      plain_text: {
        type: "string",
        description: "Plain text version of the file.",
      },
      preview_is_truncated: {
        type: "boolean",
        description: "Whether the preview was truncated.",
      },
      preview_plain_text: {
        type: "string",
        description: "Plain text preview.",
      },
      converted_pdf: {
        type: "string",
        description: "URL to a converted PDF version of the file.",
      },
      deanimate: {
        type: "string",
        description: "URL to deanimated version of the file (distinct from `deanimate_gif`).",
      },
      thumb_480_gif: {
        type: "string",
        description: "URL to animated 480px thumbnail for GIFs.",
      },
      thumb_480_h: {
        type: "integer",
        description: "Height of the 480px thumbnail.",
      },
      thumb_480_w: {
        type: "integer",
        description: "Width of the 480px thumbnail.",
      },
      thumb_720_h: {
        type: "integer",
        description: "Height of the 720px thumbnail.",
      },
      thumb_720_w: {
        type: "integer",
        description: "Width of the 720px thumbnail.",
      },
      thumb_800: {
        type: "string",
        description: "URL to 800px thumbnail.",
      },
      thumb_800_h: {
        type: "integer",
        description: "Height of the 800px thumbnail.",
      },
      thumb_800_w: {
        type: "integer",
        description: "Width of the 800px thumbnail.",
      },
      thumb_960_h: {
        type: "integer",
        description: "Height of the 960px thumbnail.",
      },
      thumb_960_w: {
        type: "integer",
        description: "Width of the 960px thumbnail.",
      },
      thumb_1024_h: {
        type: "integer",
        description: "Height of the 1024px thumbnail.",
      },
      thumb_1024_w: {
        type: "integer",
        description: "Width of the 1024px thumbnail.",
      },
      thumb_pdf: {
        type: "string",
        description: "URL to PDF thumbnail.",
      },
      thumb_pdf_h: {
        type: "integer",
        description: "Height of the PDF thumbnail.",
      },
      thumb_pdf_w: {
        type: "integer",
        description: "Width of the PDF thumbnail.",
      },
      thumb_tiny: {
        type: "string",
        description: "Tiny inline thumbnail (base64-encoded).",
      },
      thumb_video: {
        type: "string",
        description: "URL to video thumbnail.",
      },
      thumb_video_h: {
        type: "integer",
        description: "Height of the video thumbnail.",
      },
      thumb_video_ts: {
        type: "string",
        description: "Timestamp within the video used for the thumbnail.",
      },
      thumb_video_w: {
        type: "integer",
        description: "Width of the video thumbnail.",
      },
      url_static_preview: {
        type: "string",
        description: "URL to a static preview image.",
      },
      huddle_date_end: {
        type: "integer",
        description: "End time of the huddle (Unix timestamp).",
      },
      huddle_date_start: {
        type: "integer",
        description: "Start time of the huddle (Unix timestamp).",
      },
      huddle_participant_ids: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "User IDs of all huddle participants.",
      },
      huddle_summary_id: {
        type: "string",
        description: "ID of the associated huddle summary.",
      },
      huddle_transcript_file_id: {
        allOf: [
          {
            $ref: "#/components/schemas/file_id",
          },
        ],
        description: "ID of the associated huddle transcript file.",
      },
      huddle_transcription: {
        type: "object",
        additionalProperties: true,
        description:
          "Full huddle transcription (contains `blocks`, `lines`, `date_start`, `date_end`, `channel_id`, `transcription_time_ranges`).",
      },
      is_huddle_canvas: {
        type: "boolean",
        description: "Whether the file is a huddle canvas.",
      },
      transcription: {
        type: "object",
        additionalProperties: true,
        description: "Transcription data for audio/video files.",
      },
      transcription_hl: {
        type: "object",
        additionalProperties: true,
        description:
          "Transcription with search highlighting (contains `lines` array with `start_time_ms`, `contents`).",
      },
      app_id: {
        type: "string",
        description: "ID of the associated app.",
      },
      app_name: {
        type: "string",
        description: "Name of the associated app.",
      },
      app_provides_file_work_objects: {
        type: "boolean",
        description: "Whether the app provides file work objects.",
      },
      embedded_file_ids: {
        type: "array",
        items: {
          type: "string",
        },
        description: "IDs of files embedded within this file.",
      },
      entity_id: {
        type: "string",
        description: "Work object entity ID associated with this file.",
      },
      full_size_preview_supported: {
        type: "boolean",
        description: "Whether full size preview is supported in work objects.",
      },
      is_salesforce_file: {
        type: "boolean",
        description: "Whether the file is a Salesforce file.",
      },
      product_icon: {
        type: "object",
        additionalProperties: true,
        description: "Product icon to use when rendering the file.",
      },
      quip_thread_id: {
        type: "string",
        description: "Associated Quip thread ID.",
      },
      url_private: {
        type: "string",
        description:
          "URL with the file contents; needs an `Authorization: Bearer` header with a token that has `files:read`. Only send the token to a Slack file host.",
      },
      url_private_download: {
        type: "string",
        description:
          "URL with the file contents; needs an `Authorization: Bearer` header with a token that has `files:read`. Only send the token to a Slack file host.",
      },
      thumb_64: {
        type: "string",
        description: "URL of the 64px thumbnail; requires authorization.",
      },
      thumb_80: {
        type: "string",
        description: "URL of the 80px thumbnail; requires authorization.",
      },
      thumb_160: {
        type: "string",
        description: "URL of the 160px thumbnail; requires authorization.",
      },
      thumb_360: {
        type: "string",
        description: "URL of the 360px thumbnail; requires authorization.",
      },
      thumb_480: {
        type: "string",
        description: "URL of the 480px thumbnail; requires authorization.",
      },
      thumb_720: {
        type: "string",
        description: "URL of the 720px thumbnail; requires authorization.",
      },
      thumb_960: {
        type: "string",
        description: "URL of the 960px thumbnail; requires authorization.",
      },
      thumb_1024: {
        type: "string",
        description: "URL of the 1024px thumbnail; requires authorization.",
      },
      thumb_360_w: {
        type: "integer",
        description: "Width of the 360px thumbnail.",
      },
      thumb_360_h: {
        type: "integer",
        description: "Height of the 360px thumbnail.",
      },
      thumb_360_gif: {
        type: "string",
        description: "Animated 360px thumbnail for animated GIFs larger than 360 pixels.",
      },
      permalink_public: {
        type: "string",
        description: "Public URL of the file, if it is available to the public.",
      },
      preview: {
        type: "string",
        description: "Plain-text preview for posts and snippets.",
      },
      preview_highlight: {
        type: "string",
        description: "Syntax-highlighted HTML preview for snippets.",
      },
      lines: {
        type: "integer",
        description: "Total number of lines in a snippet.",
      },
      lines_more: {
        type: "integer",
        description: "Number of snippet lines not shown in the preview.",
      },
      comments_count: {
        type: "integer",
        description: "Number of comments on the file.",
      },
      deanimate_gif: {
        type: "string",
        description: "URL of a deanimated (static) version of an animated GIF.",
      },
      pjpeg: {
        type: "string",
        description: "URL of a progressive JPEG version of the image.",
      },
      image_exif_rotation: {
        type: "integer",
      },
      original_w: {
        type: "integer",
        description: "Width of the original image.",
      },
      original_h: {
        type: "integer",
        description: "Height of the original image.",
      },
      shares: {
        type: "object",
        description:
          "Where the file is shared, keyed by channel ID; each share lists ts, thread and reply details.",
        properties: {
          public: {
            type: "object",
            additionalProperties: true,
            description: "Shares in public channels, keyed by channel ID.",
          },
          private: {
            type: "object",
            additionalProperties: true,
            description: "Shares in private channels, keyed by channel ID.",
          },
        },
        additionalProperties: true,
      },
      display_as_bot: {
        type: "boolean",
      },
      username: {
        type: "string",
      },
      has_rich_preview: {
        type: "boolean",
      },
    },
    additionalProperties: true,
  },
  user: {
    type: "object",
    description:
      "A workspace user (users.info, users.list). The composition varies by API and workspace; missing data may be absent, null, or an empty string. The same name types Calls API participants (calls.add, calls.participants.add/remove `users`, call `users`), which carry `slack_id` and/or `external_id` instead.",
    properties: {
      always_active: {
        type: "boolean",
        description: "Indicates that a bot user is set to be constantly active in presence status.",
      },
      color: {
        type: "string",
        description: "Used in some clients to display a special username color.",
      },
      deleted: {
        type: "boolean",
        description:
          "This user has been deactivated when the value of this field is `true`. Otherwise the value is `false`, or the field may not appear at all.",
      },
      enterprise_id: {
        allOf: [
          {
            $ref: "#/components/schemas/enterprise_id",
          },
        ],
        description: "Enterprise org ID (enterprise variant top-level field).",
      },
      enterprise_name: {
        type: "string",
        description: "Enterprise org name (enterprise variant top-level field).",
      },
      enterprise_user: {
        type: "object",
        description: "Info related to an Enterprise organization user.",
        properties: {
          id: {
            allOf: [
              {
                $ref: "#/components/schemas/enterprise_user_id",
              },
            ],
            description: "Enterprise user ID; recommended over the root-level `id` when provided.",
          },
          enterprise_id: {
            allOf: [
              {
                $ref: "#/components/schemas/enterprise_id",
              },
            ],
            description: "A unique ID for the Enterprise organization this user belongs to.",
          },
          enterprise_name: {
            type: "string",
            description: "A display name for the Enterprise organization.",
          },
          is_admin: {
            type: "boolean",
            description: "Whether the user is an Admin of the Enterprise organization.",
          },
          is_owner: {
            type: "boolean",
            description: "Whether the user is an Owner of the Enterprise organization.",
          },
          is_primary_owner: {
            type: "boolean",
            description: "Whether the user is the primary owner of the enterprise.",
          },
          teams: {
            type: "array",
            items: {
              $ref: "#/components/schemas/workspace_id",
            },
            description: "Workspace IDs in the Enterprise organization.",
          },
        },
        additionalProperties: true,
      },
      first_login: {
        type: "integer",
        description: "Unix timestamp of user's first login.",
      },
      has_2fa: {
        type: "boolean",
        description:
          "Describes whether two-factor authentication is enabled for this user. Only visible if the user executing the call is an admin.",
      },
      id: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description:
          "Identifier for this workspace user, unique to the workspace. Use it together with `team_id` as a unique key. Treat the format as opaque.",
      },
      is_admin: {
        type: "boolean",
        description: "Indicates whether the user is an Admin of the current workspace.",
      },
      is_agentforce_bot: {
        type: "boolean",
        description: "Whether this is an Agentforce bot user.",
      },
      is_app_user: {
        type: "boolean",
        description: "Indicates whether the user is an authorized user of the calling app.",
      },
      is_bot: {
        type: "boolean",
        description:
          "Indicates whether the user is actually a bot user. Bleep bloop. Note that Slackbot is special, so `is_bot` will be false for it.",
      },
      is_email_confirmed: {
        type: "boolean",
        description: "Whether the user's email address has been confirmed.",
      },
      is_external: {
        type: "boolean",
        description: "Whether the user is external to the workspace.",
      },
      is_forgotten: {
        type: "boolean",
        description: "Whether the user has been GDPR-forgotten.",
      },
      is_invited_user: {
        type: "boolean",
        description:
          "Only present (and always true) when a user has been invited but has not yet signed in.",
      },
      is_owner: {
        type: "boolean",
        description: "Indicates whether the user is an Owner of the current workspace.",
      },
      is_primary_owner: {
        type: "boolean",
        description: "Indicates whether the user is the Primary Owner of the current workspace.",
      },
      is_profile_only_user: {
        type: "boolean",
        description: "Whether this is a profile-only user (enterprise variant).",
      },
      is_restricted: {
        type: "boolean",
        description:
          "Indicates whether or not the user is a guest user. Use in combination with the `is_ultra_restricted` field to check if the user is a single-channel guest user.",
      },
      is_stranger: {
        type: "boolean",
        description:
          "If `true`, this user belongs to a different workspace than the one associated with your app's token, and isn't in any shared channels visible to your app. If `false` (or this field is not present), the user is either from the same workspace as associated with your app's token, or they are from a different workspace, but are in a shared channel that your app has access to. Read our shared channels docs for more detail.",
      },
      is_ultra_restricted: {
        type: "boolean",
        description: "Indicates whether or not the user is a single-channel guest.",
      },
      is_workflow_bot: {
        type: "boolean",
        description: "Whether this is a workflow bot user.",
      },
      locale: {
        type: "string",
        description:
          "Contains a IETF language code that represents this user's chosen display language for Slack clients. Useful for localizing your apps.",
      },
      manual_presence: {
        type: "string",
        description: "User's manually-set presence value.",
      },
      name: {
        type: "string",
        description:
          "Don't use this. It once indicated the preferred username for a user, but that behavior has fundamentally changed since.",
      },
      presence: {
        type: "string",
        description: 'User\'s current presence status (e.g. "active", "away").',
      },
      profile: {
        allOf: [
          {
            $ref: "#/components/schemas/user_profile",
          },
        ],
        description: "The user's workspace profile.",
      },
      real_name: {
        type: "string",
        description: "User's full real name (top-level copy from profile).",
      },
      restricted_user_type: {
        type: "integer",
        description: "Numeric type classification for restricted/guest users.",
      },
      suspended: {
        type: "boolean",
        description: "Whether the user account is suspended (non-enterprise variant).",
      },
      team: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "Workspace ID (non-enterprise variant).",
      },
      team_id: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "Workspace ID the user belongs to.",
      },
      team_profile: {
        type: "object",
        additionalProperties: true,
        description: "Team profile fields and sections definitions.",
      },
      teams: {
        type: "array",
        items: {
          $ref: "#/components/schemas/team_id",
        },
        description: "Workspace IDs the user belongs to (enterprise variant).",
      },
      two_factor_type: {
        type: "string",
        description: "Type of two-factor authentication in use; present only if `has_2fa` is true.",
        enum: ["app", "sms"],
      },
      tz: {
        type: "string",
        description:
          "A human-readable string for the geographic timezone-related region this user has specified in their account.",
      },
      tz_label: {
        type: "string",
        description: "Describes the commonly used name of the `tz` timezone.",
      },
      tz_offset: {
        type: "number",
        description:
          "Indicates the number of seconds to offset UTC time by for this user's `tz`. Changes silently if changed due to daylight savings.",
      },
      updated: {
        type: "number",
        description: "A Unix timestamp indicating when the user object was last updated.",
      },
      who_can_share_contact_card: {
        type: "string",
        description: "Contact card sharing permission setting.",
      },
      slack_id: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "Calls API participants only: the Slack user ID of the participant.",
      },
      external_id: {
        type: "string",
        description:
          "Calls API participants only: a unique ID created by the app for a participant whose Slack ID is unknown.",
      },
      display_name: {
        type: "string",
        description: "Calls API participants only: display name of an external participant.",
      },
      avatar_url: {
        type: "string",
        description: "Calls API participants only: avatar URL of an external participant.",
      },
    },
    additionalProperties: true,
  },
  user_profile: {
    type: "object",
    description: "A user's workspace profile. Users may have additional custom fields in `fields`.",
    properties: {
      always_active: {
        type: "boolean",
        description: "Indicates that a bot user is set to be constantly active in presence status.",
      },
      api_app_id: {
        allOf: [
          {
            $ref: "#/components/schemas/app_id",
          },
        ],
        description: "App ID associated with this bot/app user.",
      },
      avatar_hash: {
        type: "string",
        description: "Hash of the user's profile image.",
      },
      bot_id: {
        allOf: [
          {
            $ref: "#/components/schemas/bot_id",
          },
        ],
        description: "Bot ID if this is a bot user profile.",
      },
      display_name: {
        type: "string",
        description:
          "The display name the user has chosen to identify themselves by in their workspace profile. Do not use this field as a unique identifier for a user, as it may change at any time. Instead, use `id` and `team_id` in concert.",
      },
      display_name_normalized: {
        type: "string",
        description: "The `display_name` field, but with any non-Latin characters filtered out.",
      },
      email: {
        type: "string",
        description:
          "A valid email address. It cannot have spaces, and it must have an `@` and a domain. It cannot be in use by another member of the same team. Changing a user's email address will send an email to both the old and new addresses, and also post a Slack system message to the user informing them of the change. This field can only be changed _by admins_ for users on paid teams.",
      },
      fields: {
        type: "object",
        description: "The user's custom profile fields, keyed by field ID.",
        additionalProperties: {
          type: "object",
          properties: {
            value: {
              type: "string",
            },
            alt: {
              type: "string",
            },
          },
          additionalProperties: true,
        },
      },
      first_name: {
        type: "string",
        description:
          "The user's first name. The name `slackbot` cannot be used. Updating `first_name` will update the first name within `real_name`.",
      },
      guest_expiration_ts: {
        type: "integer",
        nullable: true,
        description: "Unix timestamp when the guest account expires.",
      },
      guest_invited_by: {
        type: "string",
        nullable: true,
        description: "User ID of who invited this guest.",
      },
      huddle_state: {
        type: "string",
        description:
          "User's current huddle status: `default_unset`, `in_a_huddle` or `available_for_huddle`.",
      },
      huddle_state_call_id: {
        type: "string",
        nullable: true,
        description: "Call ID of the active huddle.",
      },
      huddle_state_channel_id: {
        type: "string",
        nullable: true,
        description: "Channel ID of the active huddle.",
      },
      huddle_state_expiration_ts: {
        type: "integer",
        description: "When the huddle state expires.",
      },
      image_24: {
        type: "string",
        description: "24px profile image URL.",
        nullable: true,
      },
      image_1024: {
        type: "string",
        description: "1024px profile image URL.",
        nullable: true,
      },
      image_original: {
        type: "string",
        description: "Original profile image URL.",
        nullable: true,
      },
      is_agentforce_bot: {
        type: "boolean",
        description: "Whether this is an Agentforce bot.",
      },
      is_app_user: {
        type: "boolean",
        description: "Whether this is an app user (profile-level copy).",
      },
      is_custom_image: {
        type: "boolean",
        description: "Whether the user uploaded a custom profile image.",
      },
      is_restricted: {
        type: "boolean",
        nullable: true,
        description: "Guest user status (profile-level copy).",
      },
      is_sidekick_bot: {
        type: "boolean",
        description: "Whether this is a Sidekick bot.",
      },
      is_ultra_restricted: {
        type: "boolean",
        nullable: true,
        description: "Single-channel guest status (profile-level copy).",
      },
      last_avatar_image_hash: {
        type: "string",
        description: "Hash of the last avatar image.",
      },
      last_name: {
        type: "string",
        description:
          "The user's last name. The name `slackbot` cannot be used. Updating `last_name` will update the second name within `real_name`.",
      },
      memberships_count: {
        type: "integer",
        description: "Number of channel memberships.",
      },
      name: {
        type: "string",
        nullable: true,
        description: "Name (profile-level copy).",
      },
      phone: {
        type: "string",
        description: "The user's phone number, in any format.",
      },
      pronouns: {
        type: "string",
        description: "The pronouns the user prefers to be addressed by.",
      },
      real_name: {
        type: "string",
        description:
          "The user's first and last name. Updating this field will update `first_name` and `last_name`. If only one name is provided, the value of `last_name` will be cleared.",
      },
      real_name_normalized: {
        type: "string",
        description: "The `real_name` field, but with any non-Latin characters filtered out.",
      },
      restricted_user_type: {
        type: "integer",
        nullable: true,
        description: "Numeric restricted user type (profile-level copy).",
      },
      skype: {
        type: "string",
        description:
          "A shadow from a bygone era. It will always be an empty string and cannot be set otherwise.",
      },
      start_date: {
        type: "string",
        description:
          "The date the person joined the organization. Only available if Slack Atlas is enabled.",
      },
      status_clear_on_focus_end: {
        type: "boolean",
        description: "Whether to clear status when focus mode ends.",
      },
      status_emoji: {
        type: "string",
        description: "The displayed emoji that is enabled for the Slack team, such as `:train:`.",
      },
      status_emoji_display_info: {
        type: "array",
        items: {
          type: "object",
          properties: {
            emoji_name: {
              type: "string",
            },
            display_alias: {
              type: "string",
            },
            display_url: {
              type: "string",
            },
            unicode: {
              type: "string",
            },
          },
          additionalProperties: true,
        },
        description: "Rich emoji display info for the status emoji.",
      },
      status_expiration: {
        type: "integer",
        description:
          "The Unix timestamp of when the status will expire. Providing `0` or omitting this field results in a custom status that will not expire.",
      },
      status_text: {
        type: "string",
        description: "The displayed text of up to 100 characters. We strongly encourage brevity.",
      },
      status_text_canonical: {
        type: "string",
        nullable: true,
        description: "Canonical/system status text.",
      },
      team: {
        allOf: [
          {
            $ref: "#/components/schemas/team_id",
          },
        ],
        description: "The ID of the team the user is on.",
      },
      title: {
        type: "string",
        description: "The user's title.",
      },
      updated: {
        type: "integer",
        description: "Profile last updated timestamp.",
      },
      user_id: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "User ID (profile-level copy).",
      },
      username: {
        type: "string",
        nullable: true,
        description: "Username.",
      },
      who_can_share_contact_card: {
        type: "string",
        description: "Contact card sharing permission.",
      },
      image_32: {
        type: "string",
        description: "32px profile image URL.",
        nullable: true,
      },
      image_48: {
        type: "string",
        description: "48px profile image URL.",
        nullable: true,
      },
      image_72: {
        type: "string",
        description: "72px profile image URL.",
        nullable: true,
      },
      image_192: {
        type: "string",
        description: "192px profile image URL.",
        nullable: true,
      },
      image_512: {
        type: "string",
        description: "512px profile image URL.",
        nullable: true,
      },
    },
    additionalProperties: true,
  },
  subteam: {
    type: "object",
    description: "A user group (subteam).",
    properties: {
      auto_provision: {
        type: "boolean",
        description: "Whether members are auto-provisioned into this group.",
      },
      auto_type: {
        type: "string",
        description:
          "`admins` for a Workspace Admins group, `owner` for a Workspace Owners group, or null for a custom group. Examples also show `admin`.",
        nullable: true,
      },
      channel_count: {
        type: "integer",
        description: "Number of channels associated with this usergroup.",
      },
      channels: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel_id",
        },
        description: "Channel IDs associated with this usergroup.",
      },
      created_by: {
        type: "string",
        nullable: true,
        description: "User ID of the member who created the user group.",
      },
      date_create: {
        type: "integer",
        description: "When the user group was created.",
      },
      date_delete: {
        type: "integer",
        description: "Non-zero value for disabled groups.",
      },
      date_update: {
        type: "integer",
        description: "When the user group was last updated.",
      },
      deleted_by: {
        type: "string",
        nullable: true,
        description: "User ID of the member who deleted the user group.",
      },
      description: {
        type: "string",
        description: "Explains the purpose of the group (optional).",
      },
      enterprise_id: {
        allOf: [
          {
            $ref: "#/components/schemas/enterprise_id",
          },
        ],
        description: "Enterprise organization ID this usergroup belongs to.",
      },
      enterprise_subteam_id: {
        type: "string",
        description: "Enterprise-level subteam ID.",
      },
      handle: {
        type: "string",
        description:
          "Indicates the value used to notify group members via a mention without a leading @ sign.",
      },
      id: {
        allOf: [
          {
            $ref: "#/components/schemas/subteam_id",
          },
        ],
        description: "The ID of the user group.",
      },
      is_editing_restricted: {
        type: "boolean",
        description: "Whether editing the usergroup is restricted.",
      },
      is_external: {
        type: "boolean",
        description: "Indicates if the user group is external.",
      },
      is_idp_group: {
        type: "boolean",
        description: "Whether this usergroup is synced from an identity provider (SCIM/SSO).",
      },
      is_membership_locked: {
        type: "boolean",
        description: "Whether membership changes are locked.",
      },
      is_org_level: {
        type: "boolean",
        description: "Whether this is an org-level (enterprise-wide) usergroup.",
      },
      is_section: {
        type: "boolean",
        description: "Whether this usergroup represents a sidebar section.",
      },
      is_subteam: {
        type: "boolean",
        description: "Whether this is a subteam.",
      },
      is_usergroup: {
        type: "boolean",
        description: "Indicates if the object is a user group.",
      },
      is_visible: {
        type: "boolean",
        description: "Whether the usergroup is visible to members.",
      },
      name: {
        type: "string",
        description: "Indicates the friendly name of the group.",
      },
      prefs: {
        type: "object",
        description:
          "Default channels and groups (private channels) members are invited to on joining.",
        properties: {
          channels: {
            type: "array",
            items: {
              $ref: "#/components/schemas/channel_id",
            },
            description: "Default channels members are invited to on joining.",
          },
          groups: {
            type: "array",
            items: {
              $ref: "#/components/schemas/channel",
            },
            description: "Default private channels members are invited to on joining.",
          },
          file_id: {
            type: "string",
          },
          additional_channels: {
            type: "array",
            items: {
              $ref: "#/components/schemas/channel_id",
            },
          },
        },
        additionalProperties: true,
      },
      team_id: {
        type: "string",
        description: "The ID of the team.",
      },
      teams: {
        type: "array",
        items: {
          $ref: "#/components/schemas/workspace_id",
        },
        description: "Workspace IDs this usergroup spans (for org-level groups).",
      },
      updated_by: {
        type: "string",
        nullable: true,
        description: "User ID of the member who updated the user group.",
      },
      user_count: {
        anyOf: [
          {
            type: "integer",
          },
          {
            type: "string",
          },
        ],
        description: "Total number of users in the group. Examples return it as a numeric string.",
      },
      users: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "User IDs of the members; included when `include_users` is enabled.",
      },
    },
  },
  bookmark: {
    type: "object",
    description: "A channel bookmark.",
    properties: {
      id: {
        type: "string",
        description: "Bookmark ID.",
      },
      channel_id: {
        allOf: [
          {
            $ref: "#/components/schemas/channel",
          },
        ],
        description: "Channel the bookmark belongs to.",
      },
      title: {
        type: "string",
      },
      link: {
        type: "string",
        description: "Bookmarked URL.",
      },
      emoji: {
        type: "string",
      },
      icon_url: {
        type: "string",
      },
      type: {
        type: "string",
        description: "Bookmark type; `bookmarks.add` currently accepts `link`.",
      },
      entity_id: {
        type: "string",
        nullable: true,
      },
      date_created: {
        type: "integer",
        description: "Unix timestamp.",
      },
      date_updated: {
        type: "integer",
        description: "Unix timestamp; 0 if never updated.",
      },
      rank: {
        type: "string",
      },
      last_updated_by_user_id: {
        $ref: "#/components/schemas/user_id",
      },
      last_updated_by_team_id: {
        $ref: "#/components/schemas/team_id",
      },
      shortcut_id: {
        type: "string",
        nullable: true,
      },
      app_id: {
        type: "string",
        nullable: true,
      },
    },
    additionalProperties: true,
  },
  reminder: {
    type: "object",
    description: "A reminder. The reminders API is retired and degraded.",
    properties: {
      id: {
        type: "string",
        description: "Reminder ID.",
      },
      creator: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "User who created the reminder.",
      },
      user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "User the reminder is for.",
      },
      text: {
        type: "string",
      },
      recurring: {
        type: "boolean",
      },
      time: {
        type: "integer",
        description:
          "Unix timestamp of when the reminder fires. Only non-recurring reminders have it.",
      },
      complete_ts: {
        type: "integer",
        description:
          "Unix timestamp of completion, 0 if not complete. Only non-recurring reminders have it.",
      },
    },
  },
  info: {
    type: "object",
    description: "A Call registered through the Calls API.",
    properties: {
      id: {
        type: "string",
        description: "The Call ID; use it with the `call` block or the calls.* methods.",
      },
      date_start: {
        type: "integer",
        description: "Unix timestamp of the call start time.",
      },
      external_unique_id: {
        type: "string",
        description:
          "An ID supplied by the 3rd-party Call provider, unique across all Calls from that service.",
      },
      join_url: {
        type: "string",
        description: "The URL required for a client to join the Call.",
      },
      desktop_app_join_url: {
        type: "string",
        description:
          "When supplied, Slack clients try to launch the 3rd-party Call directly with this URL.",
      },
      external_display_id: {
        type: "string",
        description:
          "Optional human-readable ID supplied by the Call provider, displayed in the Call object.",
      },
      title: {
        type: "string",
        description: "The name of the Call.",
      },
      users: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user",
        },
        description: "Participants of the Call.",
      },
    },
    additionalProperties: true,
  },
  view: {
    type: "object",
    description:
      "A view object; conversations.info/open return the App Home tab view (`type: home`).",
    properties: {
      id: {
        type: "string",
        description: "View ID.",
      },
      team_id: {
        $ref: "#/components/schemas/team_id",
      },
      type: {
        type: "string",
        description: "The type of view; `home` for Home tabs.",
      },
      blocks: {
        allOf: [
          {
            $ref: "#/components/schemas/blocks",
          },
        ],
        description: "Blocks that define the content of the view (max 100).",
      },
      private_metadata: {
        type: "string",
        description:
          "String sent to the app in `view_submission` and `block_actions` events (max 3000 characters).",
      },
      callback_id: {
        type: "string",
        description:
          "Identifier to recognize interactions and submissions of this view (max 255 characters).",
      },
      external_id: {
        type: "string",
        description: "Custom identifier, unique for all views per team.",
      },
      state: {
        type: "object",
        description: "Current values of input elements.",
        properties: {
          values: {
            type: "object",
            additionalProperties: true,
          },
        },
        additionalProperties: true,
      },
      hash: {
        type: "string",
        description: "Hash used to avoid race conditions when updating the view.",
      },
      close: {
        type: "object",
        additionalProperties: true,
        nullable: true,
      },
      submit: {
        type: "object",
        additionalProperties: true,
        nullable: true,
      },
      clear_on_close: {
        type: "boolean",
      },
      notify_on_close: {
        type: "boolean",
      },
      root_view_id: {
        type: "string",
        nullable: true,
      },
      previous_view_id: {
        type: "string",
        nullable: true,
      },
      app_id: {
        $ref: "#/components/schemas/app_id",
      },
      bot_id: {
        $ref: "#/components/schemas/bot_id",
      },
    },
    additionalProperties: true,
  },
  paging: {
    type: "object",
    description: "Traditional numeric page-based paging information.",
    properties: {
      count: {
        type: "integer",
        description: "Items per page.",
      },
      per_page: {
        type: "integer",
        description: "Items per page.",
      },
      page: {
        type: "integer",
        description: "Current page number.",
      },
      pages: {
        type: "integer",
        description: "Total number of pages.",
      },
      total: {
        type: "integer",
        description: "Total number of items.",
      },
      spill: {
        type: "integer",
      },
    },
    additionalProperties: true,
  },
  response_metadata: {
    type: "object",
    description: "Cursor-based pagination metadata.",
    properties: {
      next_cursor: {
        type: "string",
        description:
          "Cursor for the next page; pass it as `cursor`. An empty string, null, or missing value means there are no further results.",
      },
    },
    additionalProperties: true,
  },
  response_metadata_new: {
    type: "object",
    description: "Cursor-based pagination metadata.",
    properties: {
      next_cursor: {
        type: "string",
        description:
          "Cursor for the next page; pass it as `cursor`. An empty string, null, or missing value means there are no further results.",
      },
    },
    additionalProperties: true,
  },
  comment: {
    type: "object",
    description: "A file comment (legacy).",
    properties: {
      id: {
        type: "string",
        description: "File comment ID.",
      },
      type: {
        type: "string",
        description: "`file_comment`.",
      },
      comment: {
        type: "string",
        description: "The comment text.",
      },
      created: {
        type: "integer",
        description: "Unix timestamp.",
      },
      timestamp: {
        type: "integer",
        description: "Unix timestamp.",
      },
      user: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "Author of the comment.",
      },
      reactions: {
        type: "array",
        items: {
          type: "object",
          description: "A reaction added to the item.",
          properties: {
            name: {
              type: "string",
              description: "Name of the reaction emoji.",
            },
            count: {
              type: "integer",
              description:
                "Count of all users who made this reaction; may be greater than the length of `users`.",
            },
            users: {
              type: "array",
              items: {
                $ref: "#/components/schemas/user_id",
              },
              description:
                "A possibly incomplete list of users who added this reaction. The calling user is always included if they reacted.",
            },
          },
          additionalProperties: true,
        },
        description: "Reactions added to the comment.",
      },
    },
    additionalProperties: true,
  },
  list_column: {
    type: "object",
    description: "A List column definition.",
    required: ["key", "name", "type"],
    properties: {
      id: {
        type: "string",
        description: "Column ID (in responses).",
      },
      key: {
        type: "string",
        description: "Key of the column.",
      },
      name: {
        type: "string",
        description: "Name of the column shown in the List.",
      },
      type: {
        type: "string",
        description:
          "Column type, for example text, message, number, select, date, user, attachment, checkbox, email, phone, channel, rating, created_by, last_edited_by, created_time, last_edited_time, vote, canvas, reference, link, todo_completed, todo_assignee, todo_due_date.",
      },
      is_primary_column: {
        type: "boolean",
        description:
          "Whether the column is the primary column. Only one column can be primary, and it must be a text column.",
      },
      options: {
        type: "object",
        description: "Column options.",
        properties: {
          choices: {
            type: "array",
            items: {
              type: "object",
              properties: {
                value: {
                  type: "string",
                  description: "Value for the option.",
                },
                label: {
                  type: "string",
                  description: "Label shown in the List.",
                },
                color: {
                  type: "string",
                  description:
                    "Color: indigo, blue, cyan, pink, yellow, green, gray, red, purple, orange or brown.",
                },
              },
              additionalProperties: true,
            },
            description: "Options of a select column.",
          },
          format: {
            type: "string",
            description:
              "Used by some columns: `single_select`, `multi_select` (select columns), `single_entity`, `multi_entity` (user and channel columns).",
          },
          precision: {
            type: "integer",
            description: "Number of decimal places of a number column.",
          },
          date_format: {
            type: "string",
            description:
              "Date format of a date column: `default`, `DD/MM/YYYY`, `MM/DD/YYYY`, `YYYY/MM/DD`, `MMMM DD, YYYY` or `DD MMMM YYYY`.",
          },
          emoji: {
            type: "string",
            description: "Emoji shown by rating and vote columns, for example `:smile:`.",
          },
          emoji_team_id: {
            type: "string",
            description: "Team ID the emoji belongs to (rating columns).",
          },
          max: {
            type: "integer",
            description: "Maximum value of a rating column.",
          },
          default_value_typed: {
            type: "object",
            description: "Default values for people, channel and select columns.",
            properties: {
              user: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/user_id",
                },
              },
              channel: {
                type: "array",
                items: {
                  $ref: "#/components/schemas/channel",
                },
              },
              select: {
                type: "array",
                items: {
                  type: "string",
                },
              },
            },
            additionalProperties: true,
          },
          show_member_name: {
            type: "boolean",
            description:
              "Whether people, channel and canvas columns show the entity name. Default true.",
          },
          notify_users: {
            type: "boolean",
            description: "Whether people columns notify users when the column is updated.",
          },
        },
        additionalProperties: true,
      },
    },
    additionalProperties: true,
  },
  list_metadata: {
    type: "object",
    description: "List information: the List schema (columns), views and subtask schema.",
    properties: {
      schema: {
        type: "array",
        items: {
          $ref: "#/components/schemas/list_column",
        },
        description: "All columns of the List; header names are in `schema[].name`.",
      },
      subtask_schema: {
        type: "array",
        items: {
          $ref: "#/components/schemas/list_column",
        },
        description: "Column information for subtasks.",
      },
      views: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "All existing views of the List; view names are in `views[].name`.",
      },
      description: {
        type: "string",
      },
      description_blocks: {
        type: "array",
        items: {
          $ref: "#/components/schemas/rich_text",
        },
        description: "Rich text description of the List.",
      },
      integrations: {
        type: "array",
        items: {},
      },
      icon: {
        type: "string",
      },
      is_trial: {
        type: "boolean",
      },
      creation_source: {
        type: "object",
        additionalProperties: true,
      },
      todo_mode: {
        type: "boolean",
      },
      default_view: {
        type: "string",
      },
    },
    additionalProperties: true,
  },
  list_field: {
    type: "object",
    description:
      "A field value for a List item: `column_id` plus one value property matching the column type.",
    required: ["column_id"],
    properties: {
      column_id: {
        type: "string",
        description: "ID of the column the value is for.",
      },
      rich_text: {
        type: "array",
        items: {
          $ref: "#/components/schemas/rich_text",
        },
        description:
          "Text column value as rich text blocks; plain `text` is not accepted in requests.",
      },
      user: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "People column value.",
      },
      date: {
        type: "array",
        items: {
          $ref: "#/components/schemas/date",
        },
        description: "Date column value (`YYYY-MM-DD`).",
      },
      select: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Select column value: option values.",
      },
      checkbox: {
        type: "boolean",
        description: "Checkbox column value.",
      },
      number: {
        type: "array",
        items: {
          type: "number",
        },
        description: "Number column value.",
      },
      email: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Email column value.",
      },
      phone: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Phone column value.",
      },
      attachment: {
        type: "array",
        items: {
          $ref: "#/components/schemas/file_id",
        },
        description: "Attachment column value: file IDs.",
      },
      link: {
        type: "array",
        items: {
          type: "object",
          properties: {
            original_url: {
              type: "string",
            },
            display_as_url: {
              type: "boolean",
            },
            display_name: {
              type: "string",
            },
          },
          additionalProperties: true,
        },
        description: "Link column value.",
      },
      message: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Message column value: message permalinks.",
      },
      rating: {
        type: "array",
        items: {
          type: "integer",
        },
        description: "Rating column value.",
      },
      timestamp: {
        type: "array",
        items: {
          type: "integer",
        },
        description: "Timestamp column value: Unix timestamps.",
      },
      channel: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description: "Channel column value.",
      },
      reference: {
        type: "array",
        items: {
          type: "object",
          properties: {
            file: {
              type: "object",
              properties: {
                file_id: {
                  $ref: "#/components/schemas/file_id",
                },
              },
              additionalProperties: true,
            },
          },
          additionalProperties: true,
        },
        description: "Reference column value.",
      },
    },
    additionalProperties: true,
  },
  list_cell_with_new_rows: {
    type: "object",
    description:
      "A cell update for slackLists.items.update: `column_id`, `row_id` or `row_id_to_create`, and one value property matching the column type.",
    required: ["column_id"],
    properties: {
      column_id: {
        type: "string",
        description: "ID of the column to update.",
      },
      row_id: {
        allOf: [
          {
            $ref: "#/components/schemas/list_record_id",
          },
        ],
        description: "ID of the row to update.",
      },
      row_id_to_create: {
        type: "boolean",
        description: "Set to true to create a new row with this cell.",
      },
      rich_text: {
        type: "array",
        items: {
          $ref: "#/components/schemas/rich_text",
        },
        description:
          "Text column value as rich text blocks; plain `text` is not accepted in requests.",
      },
      user: {
        type: "array",
        items: {
          $ref: "#/components/schemas/user_id",
        },
        description: "People column value.",
      },
      date: {
        type: "array",
        items: {
          $ref: "#/components/schemas/date",
        },
        description: "Date column value (`YYYY-MM-DD`).",
      },
      select: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Select column value: option values.",
      },
      checkbox: {
        type: "boolean",
        description: "Checkbox column value.",
      },
      number: {
        type: "array",
        items: {
          type: "number",
        },
        description: "Number column value.",
      },
      email: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Email column value.",
      },
      phone: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Phone column value.",
      },
      attachment: {
        type: "array",
        items: {
          $ref: "#/components/schemas/file_id",
        },
        description: "Attachment column value: file IDs.",
      },
      link: {
        type: "array",
        items: {
          type: "object",
          properties: {
            original_url: {
              type: "string",
            },
            display_as_url: {
              type: "boolean",
            },
            display_name: {
              type: "string",
            },
          },
          additionalProperties: true,
        },
        description: "Link column value.",
      },
      message: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Message column value: message permalinks.",
      },
      rating: {
        type: "array",
        items: {
          type: "integer",
        },
        description: "Rating column value.",
      },
      timestamp: {
        type: "array",
        items: {
          type: "integer",
        },
        description: "Timestamp column value: Unix timestamps.",
      },
      channel: {
        type: "array",
        items: {
          $ref: "#/components/schemas/channel",
        },
        description: "Channel column value.",
      },
      reference: {
        type: "array",
        items: {
          type: "object",
          properties: {
            file: {
              type: "object",
              properties: {
                file_id: {
                  $ref: "#/components/schemas/file_id",
                },
              },
              additionalProperties: true,
            },
          },
          additionalProperties: true,
        },
        description: "Reference column value.",
      },
    },
    additionalProperties: true,
  },
  list_item: {
    type: "object",
    description: "A List item (record, row).",
    properties: {
      id: {
        allOf: [
          {
            $ref: "#/components/schemas/list_record_id",
          },
        ],
        description: "The unique identifier of the item.",
      },
      list_id: {
        allOf: [
          {
            $ref: "#/components/schemas/file_id",
          },
        ],
        description: "The List the item belongs to.",
      },
      date_created: {
        type: "integer",
        description: "Unix timestamp when the item was created.",
      },
      created_by: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "User who created the item.",
      },
      updated_by: {
        allOf: [
          {
            $ref: "#/components/schemas/user_id",
          },
        ],
        description: "User who last updated the item.",
      },
      updated_timestamp: {
        type: "string",
        description: "String timestamp of the last update.",
      },
      parent_record_id: {
        allOf: [
          {
            $ref: "#/components/schemas/list_record_id",
          },
        ],
        description: "Present if this item is a subtask.",
      },
      fields: {
        type: "array",
        items: {
          type: "object",
          description:
            "A field value of a List item, with typed representations depending on the column type.",
          properties: {
            key: {
              type: "string",
              description: "Column key.",
            },
            column_id: {
              type: "string",
              description: "Column ID.",
            },
            value: {
              description:
                "The field value in its plain form (string, number, boolean, or a JSON-encoded string for rich text and links).",
            },
            text: {
              type: "string",
              description: "Plain-text fallback of a rich text value.",
            },
            rich_text: {
              type: "array",
              items: {
                $ref: "#/components/schemas/rich_text",
              },
            },
            user: {
              type: "array",
              items: {
                $ref: "#/components/schemas/user_id",
              },
            },
            date: {
              type: "array",
              items: {
                type: "string",
              },
            },
            select: {
              type: "array",
              items: {
                type: "string",
              },
            },
            checkbox: {
              type: "boolean",
            },
            number: {
              type: "array",
              items: {
                type: "number",
              },
            },
            email: {
              type: "array",
              items: {
                type: "string",
              },
            },
            phone: {
              type: "array",
              items: {
                type: "string",
              },
            },
            attachment: {
              type: "array",
              items: {
                $ref: "#/components/schemas/file_id",
              },
            },
            link: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: true,
              },
            },
            message: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  value: {
                    type: "string",
                    description: "Message permalink.",
                  },
                  channel_id: {
                    $ref: "#/components/schemas/channel",
                  },
                  ts: {
                    $ref: "#/components/schemas/ts",
                  },
                  thread_ts: {
                    $ref: "#/components/schemas/ts",
                  },
                },
                additionalProperties: true,
              },
            },
            rating: {
              type: "array",
              items: {
                type: "integer",
              },
            },
            timestamp: {
              type: "array",
              items: {
                type: "integer",
              },
            },
            channel: {
              type: "array",
              items: {
                $ref: "#/components/schemas/channel",
              },
            },
            reference: {
              type: "array",
              items: {
                type: "object",
                additionalProperties: true,
              },
            },
          },
          additionalProperties: true,
        },
        description: "All field values with their formatted representations.",
      },
      is_subscribed: {
        type: "boolean",
      },
    },
    additionalProperties: true,
  },
  list_export_status: {
    type: "string",
    description:
      "Current status of a List export job. Examples show `COMPLETED`; the full set of values is not documented.",
  },
  list_export_format: {
    type: "string",
    description:
      "Format of a List export. `csv` (default) or `json` for a complete, hierarchical export.",
    enum: ["csv", "json"],
  },
  file_access_level: {
    type: "string",
    description: "Access level: `read`, `write` (read and write), or `owner`.",
    enum: ["read", "write", "owner"],
  },
  rich_text: {
    type: "object",
    description: "A Block Kit `rich_text` block.",
    required: ["type"],
    properties: {
      type: {
        type: "string",
        description: "`rich_text`.",
      },
      block_id: {
        type: "string",
      },
      elements: {
        type: "array",
        items: {
          type: "object",
          required: ["type"],
          properties: {
            type: {
              type: "string",
            },
          },
          additionalProperties: true,
        },
      },
    },
    additionalProperties: true,
  },
  selection: {
    description:
      "canvases.create / conversations.canvases.create `document_content`, or one canvases.edit `changes` item.",
    anyOf: [
      {
        type: "object",
        description: "Document content.",
        properties: {
          type: {
            type: "string",
            description: "Content type; examples use `markdown`.",
          },
          markdown: {
            type: "string",
            description: "Markdown content, limited to 1 MiB.",
          },
        },
        additionalProperties: true,
      },
      {
        type: "object",
        description: "A canvas change.",
        required: ["operation"],
        properties: {
          operation: {
            type: "string",
            description: "The edit operation.",
            enum: [
              "insert_after",
              "insert_before",
              "insert_at_start",
              "insert_at_end",
              "replace",
              "delete",
              "rename",
            ],
          },
          section_id: {
            type: "string",
            description:
              "Section to edit or insert relative to; required for `insert_after`, `insert_before` and `delete`, optional for `replace`. Find it with canvases.sections.lookup.",
          },
          document_content: {
            type: "object",
            description: "Content for insert and replace operations.",
            properties: {
              type: {
                type: "string",
              },
              markdown: {
                type: "string",
              },
            },
            additionalProperties: true,
          },
          title_content: {
            type: "object",
            description: "New title for the `rename` operation (markdown only).",
            properties: {
              type: {
                type: "string",
              },
              markdown: {
                type: "string",
              },
            },
            additionalProperties: true,
          },
        },
        additionalProperties: true,
      },
    ],
  },
  criteria: {
    type: "object",
    description: "Canvas section filter criteria; criteria combine to narrow the match.",
    properties: {
      section_types: {
        type: "array",
        items: {
          type: "string",
          enum: [
            "any_header",
            "blockquote",
            "callout",
            "canvas_unfurl",
            "chart",
            "citation",
            "code_block",
            "file_unfurl",
            "flexbox",
            "h1",
            "h2",
            "h3",
            "horizontal_line",
            "list",
            "message_unfurl",
            "sfdc_record_mention",
            "sfdc_record_unfurl",
            "table",
            "user_mention",
            "user_unfurl",
          ],
        },
        description: "Section types to match.",
      },
      contains_text: {
        type: "string",
        description: "Text the section must contain.",
      },
    },
    additionalProperties: true,
  },
  team: {
    type: "object",
    description: "A workspace (team).",
    properties: {
      id: {
        $ref: "#/components/schemas/team_id",
      },
      name: {
        type: "string",
      },
      domain: {
        type: "string",
      },
      email_domain: {
        type: "string",
      },
      icon: {
        type: "object",
        description: "Team icon URLs.",
        properties: {
          image_34: {
            type: "string",
          },
          image_44: {
            type: "string",
          },
          image_68: {
            type: "string",
          },
          image_88: {
            type: "string",
          },
          image_102: {
            type: "string",
          },
          image_132: {
            type: "string",
          },
          image_default: {
            type: "boolean",
          },
        },
        additionalProperties: true,
      },
      enterprise_id: {
        $ref: "#/components/schemas/enterprise_id",
      },
      enterprise_name: {
        type: "string",
      },
    },
    additionalProperties: true,
  },
  "team-summary": {
    type: "object",
    description:
      "A workspace (team) summary as returned by team.info; Slack does not document how it differs from `team`.",
    properties: {
      id: {
        $ref: "#/components/schemas/team_id",
      },
      name: {
        type: "string",
      },
      domain: {
        type: "string",
      },
      email_domain: {
        type: "string",
      },
      icon: {
        type: "object",
        description: "Team icon URLs.",
        properties: {
          image_34: {
            type: "string",
          },
          image_44: {
            type: "string",
          },
          image_68: {
            type: "string",
          },
          image_88: {
            type: "string",
          },
          image_102: {
            type: "string",
          },
          image_132: {
            type: "string",
          },
          image_default: {
            type: "boolean",
          },
        },
        additionalProperties: true,
      },
      enterprise_id: {
        $ref: "#/components/schemas/enterprise_id",
      },
      enterprise_name: {
        type: "string",
      },
    },
    additionalProperties: true,
  },
  team_profile_field: {
    type: "object",
    description: "A custom profile field definition of the team.",
    properties: {
      id: {
        type: "string",
        description: "Profile field ID.",
      },
      ordering: {
        type: "integer",
      },
      label: {
        type: "string",
      },
      hint: {
        type: "string",
      },
      type: {
        type: "string",
        description: "Field type, for example `text`, `date`, `options_list`.",
      },
      possible_values: {
        type: "array",
        items: {
          type: "string",
        },
        description: "Values of an `options_list` field.",
        nullable: true,
      },
      options: {
        type: "object",
        properties: {
          is_scim: {
            type: "boolean",
          },
          is_protected: {
            type: "boolean",
          },
        },
        additionalProperties: true,
      },
      is_hidden: {
        type: "boolean",
      },
      section_id: {
        type: "string",
      },
    },
    additionalProperties: true,
  },
  section_metadata: {
    type: "object",
    description: "A profile section of the team.",
    properties: {
      id: {
        type: "string",
      },
      team_id: {
        $ref: "#/components/schemas/team_id",
      },
      section_type: {
        type: "string",
        description: "For example `contact`, `custom`.",
      },
      label: {
        type: "string",
      },
      order: {
        type: "integer",
      },
      is_hidden: {
        type: "boolean",
      },
    },
    additionalProperties: true,
  },
  context_msg: {
    type: "object",
    description: "A message before or after a search result message.",
    properties: {
      text: {
        type: "string",
      },
      user_id: {
        $ref: "#/components/schemas/user_id",
      },
      ts: {
        $ref: "#/components/schemas/ts",
      },
      blocks: {
        $ref: "#/components/schemas/blocks",
      },
    },
    additionalProperties: true,
  },
  activity: {
    type: "object",
    description: "An app activity log entry.",
    properties: {
      level: {
        type: "string",
        description: "Log level: trace, debug, info, warn, error or fatal.",
      },
      event_type: {
        type: "string",
        description:
          "Event type, for example `function_execution_started`, `function_execution_result`, `function_deployment`, `workflow_execution_started`.",
      },
      source: {
        type: "string",
        description: "Source of the log event: `slack` or `developer`.",
      },
      component_type: {
        type: "string",
        description: "Component type: `events_api`, `workflows`, `functions` or `tables`.",
      },
      component_id: {
        type: "string",
        description: "Component ID: 'FnXXXXXX' for functions, 'WfXXXXXX' for workflows.",
      },
      payload: {
        type: "object",
        additionalProperties: true,
        description: "Event details; the content depends on `event_type`.",
      },
      created: {
        type: "integer",
        description: "Timestamp in epoch microseconds.",
      },
      trace_id: {
        type: "string",
      },
    },
    additionalProperties: true,
  },
  blocks: {
    type: "array",
    items: {
      type: "object",
      required: ["type"],
      properties: {
        type: {
          type: "string",
          description: "The block type.",
        },
      },
      additionalProperties: true,
    },
    description: "Block Kit blocks.",
  },
  post_file: {
    type: "string",
    format: "binary",
    description: "File contents uploaded via `multipart/form-data`.",
  },
  dnd_profile_status: {
    description:
      "Undocumented by Slack (dnd.info, dnd.endSnooze, dnd.teamInfo); no example shows it. Free-form.",
  },
  home: {
    description:
      "Undocumented by Slack (`app_home` in conversations.info/open); no example shows it. Free-form.",
  },
  user_agent_status: {
    description:
      "Undocumented by Slack (`agent_status` of a stranger profile in users.profile.get). Free-form.",
  },
  user_app_acl_type: {
    description:
      "Undocumented by Slack (`app_acl_type` of a stranger profile in users.profile.get). Free-form.",
  },
  "external-record": {
    type: "object",
    additionalProperties: true,
    description:
      "Undocumented by Slack (assistant.search.context `results.enterprise` items); no example shows it. Free-form.",
  },
  "": {
    description:
      "Free-form JSON value. Used where Slack references an unnamed schema: chat.stopStream `chunks` and `blocks`, chat.unfurl `user_auth_blocks`, reminders.add `recurrence`.",
  },
  prompts: {
    type: "array",
    items: {
      type: "object",
      description: "A suggested prompt.",
      required: ["title", "message"],
      properties: {
        title: {
          type: "string",
        },
        message: {
          type: "string",
        },
      },
      additionalProperties: true,
    },
    description: "Suggested prompts, each with `title` and `message`.",
  },
  error: {
    type: "object",
    description: "Work Object flexpane error.",
    properties: {
      status: {
        type: "string",
        description: "Why the entity could not be presented.",
        enum: [
          "restricted",
          "internal_error",
          "not_found",
          "custom",
          "custom_partial_view",
          "timeout",
          "edit_error",
        ],
      },
      custom_message: {
        type: "string",
        description: "Used when status is 'custom' to provide a specific message.",
      },
      custom_title: {
        type: "string",
        description: "Used when status is 'custom' to provide a specific title.",
      },
      message_format: {
        type: "string",
        description: "String format for the custom message.",
        enum: ["markdown"],
      },
      actions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: true,
        },
        description: "Action buttons shown for this error.",
      },
    },
    additionalProperties: true,
  },
  manifest: {
    type: "object",
    additionalProperties: true,
    description:
      "An app manifest; see https://docs.slack.dev/reference/app-manifest.md. Typed free-form.",
  },
  "connect-invite": {
    type: "object",
    additionalProperties: true,
    description:
      "A Slack Connect invite (conversations.listConnectInvites). Undocumented; free-form.",
  },
  app_acl: {
    type: "object",
    additionalProperties: true,
    description:
      "Managed app permission settings (apps.managed.permissions.set output). Undocumented; free-form.",
  },
};
