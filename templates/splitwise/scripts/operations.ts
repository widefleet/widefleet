// How the template generator offers Splitwise's API: the connected person's
// profile, groups, friends, expenses, comments and notifications, and
// Splitwise's currencies and categories. This file lists the operations the
// template offers, by method and path (Splitwise's description names no
// operation IDs), with their method names. Operations that change data name the
// change they make, which decides when they ask the user first (see
// src/approval.ts). `create` only adds something new; restoring, adding
// members and changing shares change what exists and are `update`. Splitwise's
// OAuth endpoints take the OAuth app's credentials and are not described.

import { z } from "zod";

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source: "https://dev.splitwise.com/",
  service: {
    name: "Splitwise",
    className: "SplitwiseApi",
    result: "SplitwiseResult",
    properties: "SplitwiseProperties",
  },
} as const;

// Splitwise publishes its OpenAPI description inside its reference page, as
// the state Redoc renders it from, with every file of its source joined.
export const download = async () => {
  const response = await fetch(generator.source);

  if (!response.ok) throw new Error(`${generator.source} answered HTTP ${response.status}`);
  const page = await response.text();
  const start = page.indexOf("__redoc_state = ");
  const end = page.indexOf(";\n", start);

  if (start === -1 || end === -1) throw new Error(`${generator.source} holds no API description`);

  const state = z
    .object({ spec: z.object({ data: z.json() }) })
    .parse(JSON.parse(page.slice(start + "__redoc_state = ".length, end)));

  return JSON.stringify(state.spec.data);
};

export type Change = "create" | "update" | "delete" | "send";

export const operations = {
  // Users
  "GET /get_current_user": { name: "getCurrentUser" },
  "GET /get_user/{id}": { name: "getUser" },
  "POST /update_user/{id}": { name: "updateUser", change: "update" },

  // Groups
  "GET /get_groups": { name: "listGroups" },
  "GET /get_group/{id}": { name: "getGroup" },
  "POST /create_group": { name: "createGroup", change: "create" },
  "POST /delete_group/{id}": { name: "deleteGroup", change: "delete" },
  "POST /undelete_group/{id}": { name: "restoreGroup", change: "update" },
  "POST /add_user_to_group": { name: "addUserToGroup", change: "update" },
  "POST /remove_user_from_group": { name: "removeUserFromGroup", change: "delete" },

  // Friends
  "GET /get_friends": { name: "listFriends" },
  "GET /get_friend/{id}": { name: "getFriend" },
  "POST /create_friend": { name: "createFriend", change: "create" },
  "POST /create_friends": { name: "createFriends", change: "create" },
  "POST /delete_friend/{id}": { name: "deleteFriend", change: "delete" },

  // Expenses
  "GET /get_expense/{id}": { name: "getExpense" },
  "GET /get_expenses": { name: "listExpenses" },
  "POST /create_expense": { name: "createExpense", change: "create" },
  "POST /update_expense/{id}": { name: "updateExpense", change: "update" },
  "POST /delete_expense/{id}": { name: "deleteExpense", change: "delete" },
  "POST /undelete_expense/{id}": { name: "restoreExpense", change: "update" },

  // Comments
  "GET /get_comments": { name: "listComments" },
  "POST /create_comment": { name: "createComment", change: "create" },
  "POST /delete_comment/{id}": { name: "deleteComment", change: "delete" },

  // Notifications
  "GET /get_notifications": { name: "listNotifications" },

  // Currencies and categories
  "GET /get_currencies": { name: "listCurrencies" },
  "GET /get_categories": { name: "listCategories" },
} satisfies Record<string, { name: string; change?: Change | "read"; description?: string }>;
