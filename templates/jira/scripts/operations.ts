// How the template generator offers Jira's REST API for the person who
// connects their Atlassian account: the Jira platform API, and the Jira
// Software API for boards, sprints, epics and the backlog. This file lists
// the operations the template offers, by operation ID, with their method
// names, grouped as Jira's reference groups them. Operations that change data
// name the change they make, which decides when they ask the user first (see
// src/approval.ts). Only additions that leave existing data as it was count as
// `create`; `read` marks a POST that only reads, such as a search.
//
// Not offered, because they cannot work with the person's OAuth token:
// - operations only Connect or Forge apps may call, as their own app: app
//   properties, dynamic modules, app migration, the service registry, UI
//   modifications, the values of an app's custom fields, JQL function
//   precomputations, deleting an app's workflow transition rules and an app's
//   failed webhooks;
// - operations that take only basic authentication with an API token: setting
//   the locale, which Jira deprecated, issue redaction, reading users' email
//   addresses and the internal worklog lookup;
// - Jira Software's development, build, deployment, feature flag, remote link,
//   security, operations and DevOps component APIs, which take a Connect or
//   Forge app's token or OAuth client credentials of an on-premises tool.
import { download, platform } from "./openapi.ts";

export { download };

/** Where the generator reads the API, and the names of the generated code. */
export const generator = {
  kind: "openapi",
  source: platform,
  service: {
    name: "Jira",
    className: "JiraApi",
    result: "JiraResult",
    properties: "JiraProperties",
  },
} as const;

export type Change = "create" | "update" | "delete" | "send";

// An attachment upload is a multipart form of files in the field `file`.
const attachments = {
  type: "object",
  properties: {
    file: {
      type: "array",
      items: { type: "string", format: "binary" },
      description: "The files to attach, each with its name.",
    },
  },
  required: ["file"],
} as const;

export const operations = {
  // Agents
  startBatch: { name: "startBatch", change: "update" },
  startUniform: { name: "startUniform", change: "update" },

  // Announcement banner
  getBanner: { name: "getBanner" },
  setBanner: { name: "setBanner", change: "update" },

  // Issue custom field configuration (apps)
  getCustomFieldsConfigurations: { name: "getCustomFieldsConfigurations", change: "read" },
  getCustomFieldConfiguration: { name: "getCustomFieldConfiguration" },
  updateCustomFieldConfiguration: { name: "updateCustomFieldConfiguration", change: "update" },

  // Jira settings
  getApplicationProperty: { name: "getApplicationProperty" },
  getAdvancedSettings: { name: "getAdvancedSettings" },
  setApplicationProperty: { name: "setApplicationProperty", change: "update" },
  getConfiguration: { name: "getConfiguration" },

  // Application roles
  getAllApplicationRoles: { name: "getAllApplicationRoles" },
  getApplicationRole: { name: "getApplicationRole" },

  // Issue attachments
  getAttachmentContent: { name: "getAttachmentContent" },
  getAttachmentMeta: { name: "getAttachmentMeta" },
  getAttachmentThumbnail: { name: "getAttachmentThumbnail" },
  removeAttachment: { name: "removeAttachment", change: "delete" },
  getAttachment: { name: "getAttachment" },
  expandAttachmentForHumans: { name: "expandAttachmentForHumans" },
  expandAttachmentForMachines: { name: "expandAttachmentForMachines" },
  addAttachment: { name: "addAttachment", change: "create", form: attachments },

  // Audit records
  getAuditRecords: { name: "getAuditRecords" },

  // Avatars
  getAllSystemAvatars: { name: "getAllSystemAvatars" },
  getAvatars: { name: "getAvatars" },
  storeAvatar: { name: "storeAvatar", change: "create" },
  deleteAvatar: { name: "deleteAvatar", change: "delete" },
  getAvatarImageByType: { name: "getAvatarImageByType" },
  getAvatarImageByID: { name: "getAvatarImageByID" },
  getAvatarImageByOwner: { name: "getAvatarImageByOwner" },

  // Issue bulk operations
  submitBulkDelete: { name: "submitBulkDelete", change: "delete" },
  getBulkEditableFields: { name: "getBulkEditableFields" },
  submitBulkEdit: { name: "submitBulkEdit", change: "update" },
  submitBulkMove: { name: "submitBulkMove", change: "update" },
  getAvailableTransitions: { name: "getAvailableTransitions" },
  submitBulkTransition: { name: "submitBulkTransition", change: "update" },
  submitBulkUnwatch: { name: "submitBulkUnwatch", change: "update" },
  submitBulkWatch: { name: "submitBulkWatch", change: "update" },
  getBulkOperationProgress: { name: "getBulkOperationProgress" },

  // Issues
  getBulkChangelogs: { name: "getBulkChangelogs", change: "read" },
  getEvents: { name: "getEvents" },
  createIssue: { name: "createIssue", change: "create" },
  archiveIssuesAsync: { name: "archiveIssuesAsync", change: "update" },
  archiveIssues: { name: "archiveIssues", change: "update" },
  createIssues: { name: "createIssues", change: "create" },
  bulkFetchIssues: { name: "bulkFetchIssues", change: "read" },
  getCreateIssueMeta: { name: "getCreateIssueMeta" },
  getCreateIssueMetaIssueTypes: { name: "getCreateIssueMetaIssueTypes" },
  getCreateIssueMetaIssueTypeId: { name: "getCreateIssueMetaIssueTypeId" },
  getIssueAdfLimitReport: { name: "getIssueAdfLimitReport" },
  getIssueLimitReport: { name: "getIssueLimitReport" },
  unarchiveIssues: { name: "unarchiveIssues", change: "update" },
  deleteIssue: { name: "deleteIssue", change: "delete" },
  getIssue: { name: "getIssue" },
  editIssue: { name: "editIssue", change: "update" },
  assignIssue: { name: "assignIssue", change: "update" },
  getChangeLogs: { name: "getChangeLogs" },
  getChangeLogsByIds: { name: "getChangeLogsByIds", change: "read" },
  getEditIssueMeta: { name: "getEditIssueMeta" },
  notify: { name: "notify", change: "send" },
  getTransitions: { name: "getTransitions" },
  doTransition: { name: "doTransition", change: "update" },
  exportArchivedIssues: { name: "exportArchivedIssues", change: "update" },

  // Classification levels
  getAllUserDataClassificationLevels: { name: "getAllUserDataClassificationLevels" },

  // Issue comments
  getCommentsByIds: { name: "getCommentsByIds", change: "read" },
  getComments: { name: "getComments" },
  addComment: { name: "addComment", change: "create" },
  deleteComment: { name: "deleteComment", change: "delete" },
  getComment: { name: "getComment" },
  updateComment: { name: "updateComment", change: "update" },

  // Issue comment properties
  getCommentPropertyKeys: { name: "getCommentPropertyKeys" },
  deleteCommentProperty: { name: "deleteCommentProperty", change: "delete" },
  getCommentProperty: { name: "getCommentProperty" },
  setCommentProperty: { name: "setCommentProperty", change: "update" },

  // Project components
  findComponentsForProjects: { name: "findComponentsForProjects" },
  createComponent: { name: "createComponent", change: "create" },
  deleteComponent: { name: "deleteComponent", change: "delete" },
  getComponent: { name: "getComponent" },
  updateComponent: { name: "updateComponent", change: "update" },
  getComponentRelatedIssues: { name: "getComponentRelatedIssues" },
  getProjectComponentsPaginated: { name: "getProjectComponentsPaginated" },
  getProjectComponents: { name: "getProjectComponents" },

  // Field schemes
  getFieldAssociationSchemes: { name: "getFieldAssociationSchemes" },
  createFieldAssociationScheme: { name: "createFieldAssociationScheme", change: "create" },
  removeFieldsAssociatedWithSchemes: {
    name: "removeFieldsAssociatedWithSchemes",
    change: "delete",
  },
  updateFieldsAssociatedWithSchemes: {
    name: "updateFieldsAssociatedWithSchemes",
    change: "update",
  },
  removeFieldAssociationSchemeItemParameters: {
    name: "removeFieldAssociationSchemeItemParameters",
    change: "delete",
  },
  updateFieldAssociationSchemeItemParameters: {
    name: "updateFieldAssociationSchemeItemParameters",
    change: "update",
  },
  getProjectsWithFieldSchemes: { name: "getProjectsWithFieldSchemes" },
  associateProjectsToFieldAssociationSchemes: {
    name: "associateProjectsToFieldAssociationSchemes",
    change: "update",
  },
  deleteFieldAssociationScheme: { name: "deleteFieldAssociationScheme", change: "delete" },
  getFieldAssociationSchemeById: { name: "getFieldAssociationSchemeById" },
  updateFieldAssociationScheme: { name: "updateFieldAssociationScheme", change: "update" },
  cloneFieldAssociationScheme: { name: "cloneFieldAssociationScheme", change: "create" },
  searchFieldAssociationSchemeFields: { name: "searchFieldAssociationSchemeFields" },
  getFieldAssociationSchemeItemParameters: { name: "getFieldAssociationSchemeItemParameters" },
  searchFieldAssociationSchemeProjects: { name: "searchFieldAssociationSchemeProjects" },

  // Time tracking
  getSelectedTimeTrackingImplementation: { name: "getSelectedTimeTrackingImplementation" },
  selectTimeTrackingImplementation: { name: "selectTimeTrackingImplementation", change: "update" },
  getAvailableTimeTrackingImplementations: { name: "getAvailableTimeTrackingImplementations" },
  getSharedTimeTrackingConfiguration: { name: "getSharedTimeTrackingConfiguration" },
  setSharedTimeTrackingConfiguration: {
    name: "setSharedTimeTrackingConfiguration",
    change: "update",
  },

  // Issue custom field options
  getCustomFieldOption: { name: "getCustomFieldOption" },
  getOptionsForContext: { name: "getOptionsForContext" },
  createCustomFieldOption: { name: "createCustomFieldOption", change: "create" },
  updateCustomFieldOption: { name: "updateCustomFieldOption", change: "update" },
  reorderCustomFieldOptions: { name: "reorderCustomFieldOptions", change: "update" },
  deleteCustomFieldOption: { name: "deleteCustomFieldOption", change: "delete" },
  replaceCustomFieldOption: { name: "replaceCustomFieldOption", change: "delete" },

  // Dashboards
  getAllDashboards: { name: "getAllDashboards" },
  createDashboard: { name: "createDashboard", change: "create" },
  bulkEditDashboards: { name: "bulkEditDashboards", change: "update" },
  getAllAvailableDashboardGadgets: { name: "getAllAvailableDashboardGadgets" },
  getDashboardsPaginated: { name: "getDashboardsPaginated" },
  getAllGadgets: { name: "getAllGadgets" },
  addGadget: { name: "addGadget", change: "create" },
  removeGadget: { name: "removeGadget", change: "delete" },
  updateGadget: { name: "updateGadget", change: "update" },
  getDashboardItemPropertyKeys: { name: "getDashboardItemPropertyKeys" },
  deleteDashboardItemProperty: { name: "deleteDashboardItemProperty", change: "delete" },
  getDashboardItemProperty: { name: "getDashboardItemProperty" },
  setDashboardItemProperty: { name: "setDashboardItemProperty", change: "update" },
  deleteDashboard: { name: "deleteDashboard", change: "delete" },
  getDashboard: { name: "getDashboard" },
  updateDashboard: { name: "updateDashboard", change: "update" },
  copyDashboard: { name: "copyDashboard", change: "create" },

  // App data policies
  getPolicy: { name: "getPolicy" },
  getPolicies: { name: "getPolicies" },

  // Jira expressions
  analyseExpression: { name: "analyseExpression", change: "read" },
  evaluateJiraExpression: { name: "evaluateJiraExpression", change: "read" },
  evaluateJSISJiraExpression: { name: "evaluateJSISJiraExpression", change: "read" },

  // Issue fields
  getFields: { name: "getFields" },
  createCustomField: { name: "createCustomField", change: "create" },
  getFieldsPaginated: { name: "getFieldsPaginated" },
  getTrashedFieldsPaginated: { name: "getTrashedFieldsPaginated" },
  updateCustomField: { name: "updateCustomField", change: "update" },
  getFieldProjectAssociations: { name: "getFieldProjectAssociations" },
  getContextsForFieldDeprecated: { name: "getContextsForFieldDeprecated" },
  deleteCustomField: { name: "deleteCustomField", change: "delete" },
  restoreCustomField: { name: "restoreCustomField", change: "update" },
  trashCustomField: { name: "trashCustomField", change: "delete" },
  getProjectFields: { name: "getProjectFields" },

  // Issue custom field associations
  removeAssociations: { name: "removeAssociations", change: "delete" },
  createAssociations: { name: "createAssociations", change: "update" },

  // Issue custom field contexts
  getContextsForField: { name: "getContextsForField" },
  createCustomFieldContext: { name: "createCustomFieldContext", change: "create" },
  getDefaultValues: { name: "getDefaultValues" },
  setDefaultValues: { name: "setDefaultValues", change: "update" },
  getContextDefaultValues: { name: "getContextDefaultValues" },
  setContextDefaultValues: { name: "setContextDefaultValues", change: "update" },
  getIssueTypeMappingsForContexts: { name: "getIssueTypeMappingsForContexts" },
  getCustomFieldContextsForProjectsAndIssueTypes: {
    name: "getCustomFieldContextsForProjectsAndIssueTypes",
    change: "read",
  },
  getProjectContextMapping: { name: "getProjectContextMapping" },
  deleteCustomFieldContext: { name: "deleteCustomFieldContext", change: "delete" },
  updateCustomFieldContext: { name: "updateCustomFieldContext", change: "update" },
  addIssueTypesToContext: { name: "addIssueTypesToContext", change: "update" },
  removeIssueTypesFromContext: { name: "removeIssueTypesFromContext", change: "update" },
  assignProjectsToCustomFieldContext: {
    name: "assignProjectsToCustomFieldContext",
    change: "update",
  },
  removeCustomFieldContextFromProjects: {
    name: "removeCustomFieldContextFromProjects",
    change: "update",
  },

  // Screens
  getScreensForField: { name: "getScreensForField" },
  getScreens: { name: "getScreens" },
  createScreen: { name: "createScreen", change: "create" },
  addFieldToDefaultScreen: { name: "addFieldToDefaultScreen", change: "update" },
  deleteScreen: { name: "deleteScreen", change: "delete" },
  updateScreen: { name: "updateScreen", change: "update" },
  getAvailableScreenFields: { name: "getAvailableScreenFields" },

  // Issue custom field options (apps)
  getAllIssueFieldOptions: { name: "getAllIssueFieldOptions" },
  createIssueFieldOption: { name: "createIssueFieldOption", change: "create" },
  getSelectableIssueFieldOptions: { name: "getSelectableIssueFieldOptions" },
  getVisibleIssueFieldOptions: { name: "getVisibleIssueFieldOptions" },
  deleteIssueFieldOption: { name: "deleteIssueFieldOption", change: "delete" },
  getIssueFieldOption: { name: "getIssueFieldOption" },
  updateIssueFieldOption: { name: "updateIssueFieldOption", change: "update" },
  replaceIssueFieldOption: { name: "replaceIssueFieldOption", change: "delete" },

  // Issue field configurations
  getAllFieldConfigurations: { name: "getAllFieldConfigurations" },
  createFieldConfiguration: { name: "createFieldConfiguration", change: "create" },
  deleteFieldConfiguration: { name: "deleteFieldConfiguration", change: "delete" },
  updateFieldConfiguration: { name: "updateFieldConfiguration", change: "update" },
  getFieldConfigurationItems: { name: "getFieldConfigurationItems" },
  updateFieldConfigurationItems: { name: "updateFieldConfigurationItems", change: "update" },
  getAllFieldConfigurationSchemes: { name: "getAllFieldConfigurationSchemes" },
  createFieldConfigurationScheme: { name: "createFieldConfigurationScheme", change: "create" },
  getFieldConfigurationSchemeMappings: { name: "getFieldConfigurationSchemeMappings" },
  getFieldConfigurationSchemeProjectMapping: { name: "getFieldConfigurationSchemeProjectMapping" },
  assignFieldConfigurationSchemeToProject: {
    name: "assignFieldConfigurationSchemeToProject",
    change: "update",
  },
  deleteFieldConfigurationScheme: { name: "deleteFieldConfigurationScheme", change: "delete" },
  updateFieldConfigurationScheme: { name: "updateFieldConfigurationScheme", change: "update" },
  setFieldConfigurationSchemeMapping: {
    name: "setFieldConfigurationSchemeMapping",
    change: "update",
  },
  removeIssueTypesFromGlobalFieldConfigurationScheme: {
    name: "removeIssueTypesFromGlobalFieldConfigurationScheme",
    change: "update",
  },

  // Filters
  createFilter: { name: "createFilter", change: "create" },
  getFavouriteFilters: { name: "getFavouriteFilters" },
  getMyFilters: { name: "getMyFilters" },
  getFiltersPaginated: { name: "getFiltersPaginated" },
  deleteFilter: { name: "deleteFilter", change: "delete" },
  getFilter: { name: "getFilter" },
  updateFilter: { name: "updateFilter", change: "update" },
  resetColumns: { name: "resetColumns", change: "delete" },
  getColumns: { name: "getColumns" },
  setColumns: { name: "setColumns", change: "update" },
  deleteFavouriteForFilter: { name: "deleteFavouriteForFilter", change: "delete" },
  setFavouriteForFilter: { name: "setFavouriteForFilter", change: "update" },
  changeFilterOwner: { name: "changeFilterOwner", change: "update" },

  // Filter sharing
  getDefaultShareScope: { name: "getDefaultShareScope" },
  setDefaultShareScope: { name: "setDefaultShareScope", change: "update" },
  getSharePermissions: { name: "getSharePermissions" },
  addSharePermission: { name: "addSharePermission", change: "update" },
  deleteSharePermission: { name: "deleteSharePermission", change: "delete" },
  getSharePermission: { name: "getSharePermission" },

  // Issue panels
  bulkPinUnpinProjectsAsync: { name: "bulkPinUnpinProjectsAsync", change: "update" },
  getBulkPinStatus: { name: "getBulkPinStatus", change: "read" },

  // Groups
  removeGroup: { name: "removeGroup", change: "delete" },
  getGroup: { name: "getGroup" },
  createGroup: { name: "createGroup", change: "create" },
  bulkGetGroups: { name: "bulkGetGroups" },
  getUsersFromGroup: { name: "getUsersFromGroup" },
  removeUserFromGroup: { name: "removeUserFromGroup", change: "delete" },
  addUserToGroup: { name: "addUserToGroup", change: "update" },
  findGroups: { name: "findGroups" },

  // Group and user picker
  findUsersAndGroups: { name: "findUsersAndGroups" },

  // License metrics
  getLicense: { name: "getLicense" },
  getApproximateLicenseCount: { name: "getApproximateLicenseCount" },
  getApproximateApplicationLicenseCount: { name: "getApproximateApplicationLicenseCount" },

  // JQL
  getAuditEntries: { name: "getAuditEntries" },
  getAutoComplete: { name: "getAutoComplete" },
  getAutoCompletePost: { name: "getAutoCompletePost", change: "read" },
  getFieldAutoCompleteForQueryString: { name: "getFieldAutoCompleteForQueryString" },
  parseJqlQueries: { name: "parseJqlQueries", change: "read" },
  migrateQueries: { name: "migrateQueries", change: "read" },
  sanitiseJqlQueries: { name: "sanitiseJqlQueries", change: "read" },

  // Issue search
  getIssuePickerResource: { name: "getIssuePickerResource" },
  matchIssues: { name: "matchIssues", change: "read" },
  searchForIssuesUsingJql: { name: "searchForIssuesUsingJql" },
  searchForIssuesUsingJqlPost: { name: "searchForIssuesUsingJqlPost", change: "read" },
  countIssues: { name: "countIssues", change: "read" },
  searchAndReconsileIssuesUsingJql: { name: "searchAndReconsileIssuesUsingJql" },
  searchAndReconsileIssuesUsingJqlPost: {
    name: "searchAndReconsileIssuesUsingJqlPost",
    change: "read",
  },

  // Issue properties
  bulkSetIssuesPropertiesList: { name: "bulkSetIssuesPropertiesList", change: "update" },
  bulkSetIssuePropertiesByIssue: { name: "bulkSetIssuePropertiesByIssue", change: "update" },
  bulkDeleteIssueProperty: { name: "bulkDeleteIssueProperty", change: "delete" },
  bulkSetIssueProperty: { name: "bulkSetIssueProperty", change: "update" },
  getIssuePropertyKeys: { name: "getIssuePropertyKeys" },
  deleteIssueProperty: { name: "deleteIssueProperty", change: "delete" },
  getIssueProperty: { name: "getIssueProperty" },
  setIssueProperty: { name: "setIssueProperty", change: "update" },

  // Issue watchers
  getIsWatchingIssueBulk: { name: "getIsWatchingIssueBulk", change: "read" },
  removeWatcher: { name: "removeWatcher", change: "delete" },
  getIssueWatchers: { name: "getIssueWatchers" },
  addWatcher: { name: "addWatcher", change: "create" },

  // Issue remote links
  deleteRemoteIssueLinkByGlobalId: { name: "deleteRemoteIssueLinkByGlobalId", change: "delete" },
  getRemoteIssueLinks: { name: "getRemoteIssueLinks" },
  createOrUpdateRemoteIssueLink: { name: "createOrUpdateRemoteIssueLink", change: "update" },
  deleteRemoteIssueLinkById: { name: "deleteRemoteIssueLinkById", change: "delete" },
  getRemoteIssueLinkById: { name: "getRemoteIssueLinkById" },
  updateRemoteIssueLink: { name: "updateRemoteIssueLink", change: "update" },

  // Issue votes
  removeVote: { name: "removeVote", change: "delete" },
  getVotes: { name: "getVotes" },
  addVote: { name: "addVote", change: "create" },

  // Issue worklogs
  bulkDeleteWorklogs: { name: "bulkDeleteWorklogs", change: "delete" },
  getIssueWorklog: { name: "getIssueWorklog" },
  addWorklog: { name: "addWorklog", change: "update" },
  bulkMoveWorklogs: { name: "bulkMoveWorklogs", change: "update" },
  deleteWorklog: { name: "deleteWorklog", change: "delete" },
  getWorklog: { name: "getWorklog" },
  updateWorklog: { name: "updateWorklog", change: "update" },
  getIdsOfWorklogsDeletedSince: { name: "getIdsOfWorklogsDeletedSince" },
  getWorklogsForIds: { name: "getWorklogsForIds", change: "read" },
  getIdsOfWorklogsModifiedSince: { name: "getIdsOfWorklogsModifiedSince" },

  // Issue worklog properties
  getWorklogPropertyKeys: { name: "getWorklogPropertyKeys" },
  deleteWorklogProperty: { name: "deleteWorklogProperty", change: "delete" },
  getWorklogProperty: { name: "getWorklogProperty" },
  setWorklogProperty: { name: "setWorklogProperty", change: "update" },

  // Issue links
  linkIssues: { name: "linkIssues", change: "create" },
  deleteIssueLink: { name: "deleteIssueLink", change: "delete" },
  getIssueLink: { name: "getIssueLink" },

  // Issue link types
  getIssueLinkTypes: { name: "getIssueLinkTypes" },
  createIssueLinkType: { name: "createIssueLinkType", change: "create" },
  deleteIssueLinkType: { name: "deleteIssueLinkType", change: "delete" },
  getIssueLinkType: { name: "getIssueLinkType" },
  updateIssueLinkType: { name: "updateIssueLinkType", change: "update" },

  // Issue security schemes
  getIssueSecuritySchemes: { name: "getIssueSecuritySchemes" },
  createIssueSecurityScheme: { name: "createIssueSecurityScheme", change: "create" },
  getSecurityLevels: { name: "getSecurityLevels" },
  setDefaultLevels: { name: "setDefaultLevels", change: "update" },
  getSecurityLevelMembers: { name: "getSecurityLevelMembers" },
  searchProjectsUsingSecuritySchemes: { name: "searchProjectsUsingSecuritySchemes" },
  associateSchemesToProjects: { name: "associateSchemesToProjects", change: "update" },
  searchSecuritySchemes: { name: "searchSecuritySchemes" },
  getIssueSecurityScheme: { name: "getIssueSecurityScheme" },
  updateIssueSecurityScheme: { name: "updateIssueSecurityScheme", change: "update" },
  deleteSecurityScheme: { name: "deleteSecurityScheme", change: "delete" },
  addSecurityLevel: { name: "addSecurityLevel", change: "update" },
  removeLevel: { name: "removeLevel", change: "delete" },
  updateSecurityLevel: { name: "updateSecurityLevel", change: "update" },
  addSecurityLevelMembers: { name: "addSecurityLevelMembers", change: "update" },
  removeMemberFromSecurityLevel: { name: "removeMemberFromSecurityLevel", change: "delete" },

  // Issue security level
  getIssueSecurityLevelMembers: { name: "getIssueSecurityLevelMembers" },
  getIssueSecurityLevel: { name: "getIssueSecurityLevel" },

  // Issue types
  getIssueAllTypes: { name: "getIssueAllTypes" },
  createIssueType: { name: "createIssueType", change: "create" },
  getIssueTypesForProject: { name: "getIssueTypesForProject" },
  deleteIssueType: { name: "deleteIssueType", change: "delete" },
  getIssueType: { name: "getIssueType" },
  updateIssueType: { name: "updateIssueType", change: "update" },
  getAlternativeIssueTypes: { name: "getAlternativeIssueTypes" },
  createIssueTypeAvatar: { name: "createIssueTypeAvatar", change: "create" },

  // Issue type properties
  getIssueTypePropertyKeys: { name: "getIssueTypePropertyKeys" },
  deleteIssueTypeProperty: { name: "deleteIssueTypeProperty", change: "delete" },
  getIssueTypeProperty: { name: "getIssueTypeProperty" },
  setIssueTypeProperty: { name: "setIssueTypeProperty", change: "update" },

  // Issue type schemes
  getAllIssueTypeSchemes: { name: "getAllIssueTypeSchemes" },
  createIssueTypeScheme: { name: "createIssueTypeScheme", change: "create" },
  getIssueTypeSchemesMapping: { name: "getIssueTypeSchemesMapping" },
  getIssueTypeSchemeForProjects: { name: "getIssueTypeSchemeForProjects" },
  assignIssueTypeSchemeToProject: { name: "assignIssueTypeSchemeToProject", change: "update" },
  deleteIssueTypeScheme: { name: "deleteIssueTypeScheme", change: "delete" },
  updateIssueTypeScheme: { name: "updateIssueTypeScheme", change: "update" },
  addIssueTypesToIssueTypeScheme: { name: "addIssueTypesToIssueTypeScheme", change: "update" },
  reorderIssueTypesInIssueTypeScheme: {
    name: "reorderIssueTypesInIssueTypeScheme",
    change: "update",
  },
  removeIssueTypeFromIssueTypeScheme: {
    name: "removeIssueTypeFromIssueTypeScheme",
    change: "delete",
  },

  // Issue type screen schemes
  getIssueTypeScreenSchemes: { name: "getIssueTypeScreenSchemes" },
  createIssueTypeScreenScheme: { name: "createIssueTypeScreenScheme", change: "create" },
  getIssueTypeScreenSchemeMappings: { name: "getIssueTypeScreenSchemeMappings" },
  getIssueTypeScreenSchemeProjectAssociations: {
    name: "getIssueTypeScreenSchemeProjectAssociations",
  },
  assignIssueTypeScreenSchemeToProject: {
    name: "assignIssueTypeScreenSchemeToProject",
    change: "update",
  },
  deleteIssueTypeScreenScheme: { name: "deleteIssueTypeScreenScheme", change: "delete" },
  updateIssueTypeScreenScheme: { name: "updateIssueTypeScreenScheme", change: "update" },
  appendMappingsForIssueTypeScreenScheme: {
    name: "appendMappingsForIssueTypeScreenScheme",
    change: "update",
  },
  updateDefaultScreenScheme: { name: "updateDefaultScreenScheme", change: "update" },
  removeMappingsFromIssueTypeScreenScheme: {
    name: "removeMappingsFromIssueTypeScreenScheme",
    change: "update",
  },
  getProjectsForIssueTypeScreenScheme: { name: "getProjectsForIssueTypeScreenScheme" },

  // Labels
  getAllLabels: { name: "getAllLabels" },

  // Permissions
  getMyPermissions: { name: "getMyPermissions" },
  getAllPermissions: { name: "getAllPermissions" },
  getBulkPermissions: { name: "getBulkPermissions", change: "read" },
  getPermittedProjects: { name: "getPermittedProjects", change: "read" },

  // Myself
  removePreference: { name: "removePreference", change: "delete" },
  getPreference: { name: "getPreference" },
  setPreference: { name: "setPreference", change: "update" },
  getLocale: { name: "getLocale" },
  getCurrentUser: { name: "getCurrentUser" },

  // Issue notification schemes
  getNotificationSchemes: { name: "getNotificationSchemes" },
  createNotificationScheme: { name: "createNotificationScheme", change: "create" },
  getNotificationSchemeToProjectMappings: { name: "getNotificationSchemeToProjectMappings" },
  getNotificationScheme: { name: "getNotificationScheme" },
  updateNotificationScheme: { name: "updateNotificationScheme", change: "update" },
  addNotifications: { name: "addNotifications", change: "update" },
  deleteNotificationScheme: { name: "deleteNotificationScheme", change: "delete" },
  removeNotificationFromNotificationScheme: {
    name: "removeNotificationFromNotificationScheme",
    change: "delete",
  },

  // Permission schemes
  getAllPermissionSchemes: { name: "getAllPermissionSchemes" },
  createPermissionScheme: { name: "createPermissionScheme", change: "create" },
  deletePermissionScheme: { name: "deletePermissionScheme", change: "delete" },
  getPermissionScheme: { name: "getPermissionScheme" },
  updatePermissionScheme: { name: "updatePermissionScheme", change: "update" },
  getPermissionSchemeGrants: { name: "getPermissionSchemeGrants" },
  createPermissionGrant: { name: "createPermissionGrant", change: "update" },
  deletePermissionSchemeEntity: { name: "deletePermissionSchemeEntity", change: "delete" },
  getPermissionSchemeGrant: { name: "getPermissionSchemeGrant" },

  // Plans
  getPlans: { name: "getPlans" },
  createPlan: { name: "createPlan", change: "create" },
  getPlan: { name: "getPlan" },
  updatePlan: { name: "updatePlan", change: "update" },
  archivePlan: { name: "archivePlan", change: "update" },
  duplicatePlan: { name: "duplicatePlan", change: "create" },
  trashPlan: { name: "trashPlan", change: "update" },

  // Teams in plan
  getTeams: { name: "getTeams" },
  addAtlassianTeam: { name: "addAtlassianTeam", change: "update" },
  removeAtlassianTeam: { name: "removeAtlassianTeam", change: "delete" },
  getAtlassianTeam: { name: "getAtlassianTeam" },
  updateAtlassianTeam: { name: "updateAtlassianTeam", change: "update" },
  createPlanOnlyTeam: { name: "createPlanOnlyTeam", change: "create" },
  deletePlanOnlyTeam: { name: "deletePlanOnlyTeam", change: "delete" },
  getPlanOnlyTeam: { name: "getPlanOnlyTeam" },
  updatePlanOnlyTeam: { name: "updatePlanOnlyTeam", change: "update" },

  // Policies
  listPolicies: { name: "listPolicies" },
  getPolicyState: { name: "getPolicyState" },
  setProjectPolicies: { name: "setProjectPolicies", change: "update" },
  getProjectRules: { name: "getProjectRules" },
  validatePolicyApplication: { name: "validatePolicyApplication", change: "read" },
  addPolicyToProjects: { name: "addPolicyToProjects", change: "update" },
  removePolicyFromProjects: { name: "removePolicyFromProjects", change: "update" },

  // Issue priorities
  getPriorities: { name: "getPriorities" },
  createPriority: { name: "createPriority", change: "create" },
  setDefaultPriority: { name: "setDefaultPriority", change: "update" },
  movePriorities: { name: "movePriorities", change: "update" },
  searchPriorities: { name: "searchPriorities" },
  deletePriority: { name: "deletePriority", change: "delete" },
  getPriority: { name: "getPriority" },
  updatePriority: { name: "updatePriority", change: "update" },

  // Priority schemes
  getPrioritySchemes: { name: "getPrioritySchemes" },
  createPriorityScheme: { name: "createPriorityScheme", change: "create" },
  suggestedPrioritiesForMappings: { name: "suggestedPrioritiesForMappings", change: "read" },
  getAvailablePrioritiesByPriorityScheme: { name: "getAvailablePrioritiesByPriorityScheme" },
  deletePriorityScheme: { name: "deletePriorityScheme", change: "delete" },
  updatePriorityScheme: { name: "updatePriorityScheme", change: "update" },
  getPrioritiesByPriorityScheme: { name: "getPrioritiesByPriorityScheme" },
  getProjectsByPriorityScheme: { name: "getProjectsByPriorityScheme" },

  // Projects
  getAllProjects: { name: "getAllProjects" },
  createProject: { name: "createProject", change: "create" },
  getRecent: { name: "getRecent" },
  searchProjects: { name: "searchProjects" },
  deleteProject: { name: "deleteProject", change: "delete" },
  getProject: { name: "getProject" },
  updateProject: { name: "updateProject", change: "update" },
  archiveProject: { name: "archiveProject", change: "update" },
  deleteProjectAsynchronously: { name: "deleteProjectAsynchronously", change: "delete" },
  restore: { name: "restore", change: "update" },
  getAllStatuses: { name: "getAllStatuses" },
  getHierarchy: { name: "getHierarchy" },
  getNotificationSchemeForProject: { name: "getNotificationSchemeForProject" },

  // Project templates
  createProjectWithCustomTemplate: { name: "createProjectWithCustomTemplate", change: "create" },
  editTemplate: { name: "editTemplate", change: "update" },
  liveTemplate: { name: "liveTemplate" },
  removeTemplate: { name: "removeTemplate", change: "delete" },
  saveTemplate: { name: "saveTemplate", change: "create" },

  // Project types
  getAllProjectTypes: { name: "getAllProjectTypes" },
  getAllAccessibleProjectTypes: { name: "getAllAccessibleProjectTypes" },
  getProjectTypeByKey: { name: "getProjectTypeByKey" },
  getAccessibleProjectTypeByKey: { name: "getAccessibleProjectTypeByKey" },

  // Project avatars
  updateProjectAvatar: { name: "updateProjectAvatar", change: "update" },
  deleteProjectAvatar: { name: "deleteProjectAvatar", change: "delete" },
  createProjectAvatar: { name: "createProjectAvatar", change: "create" },
  getAllProjectAvatars: { name: "getAllProjectAvatars" },

  // Project classification levels
  getProjectClassificationConfig: { name: "getProjectClassificationConfig" },
  removeDefaultProjectClassification: {
    name: "removeDefaultProjectClassification",
    change: "delete",
  },
  getDefaultProjectClassification: { name: "getDefaultProjectClassification" },
  updateDefaultProjectClassification: {
    name: "updateDefaultProjectClassification",
    change: "update",
  },

  // Project features
  getFeaturesForProject: { name: "getFeaturesForProject" },
  toggleFeatureForProject: { name: "toggleFeatureForProject", change: "update" },

  // Project properties
  getProjectPropertyKeys: { name: "getProjectPropertyKeys" },
  deleteProjectProperty: { name: "deleteProjectProperty", change: "delete" },
  getProjectProperty: { name: "getProjectProperty" },
  setProjectProperty: { name: "setProjectProperty", change: "update" },

  // Project roles
  getProjectRoles: { name: "getProjectRoles" },
  getProjectRole: { name: "getProjectRole" },
  getProjectRoleDetails: { name: "getProjectRoleDetails" },
  getAllProjectRoles: { name: "getAllProjectRoles" },
  createProjectRole: { name: "createProjectRole", change: "create" },
  deleteProjectRole: { name: "deleteProjectRole", change: "delete" },
  getProjectRoleById: { name: "getProjectRoleById" },
  partialUpdateProjectRole: { name: "partialUpdateProjectRole", change: "update" },
  fullyUpdateProjectRole: { name: "fullyUpdateProjectRole", change: "update" },

  // Project role actors
  deleteActor: { name: "deleteActor", change: "delete" },
  addActorUsers: { name: "addActorUsers", change: "update" },
  setActors: { name: "setActors", change: "update" },
  deleteProjectRoleActorsFromRole: { name: "deleteProjectRoleActorsFromRole", change: "delete" },
  getProjectRoleActorsForRole: { name: "getProjectRoleActorsForRole" },
  addProjectRoleActorsToRole: { name: "addProjectRoleActorsToRole", change: "update" },

  // Project versions
  getProjectVersionsPaginated: { name: "getProjectVersionsPaginated" },
  getProjectVersions: { name: "getProjectVersions" },
  createVersion: { name: "createVersion", change: "create" },
  deleteVersion: { name: "deleteVersion", change: "delete" },
  getVersion: { name: "getVersion" },
  updateVersion: { name: "updateVersion", change: "update" },
  mergeVersions: { name: "mergeVersions", change: "update" },
  moveVersion: { name: "moveVersion", change: "update" },
  getVersionRelatedIssues: { name: "getVersionRelatedIssues" },
  getRelatedWork: { name: "getRelatedWork" },
  createRelatedWork: { name: "createRelatedWork", change: "create" },
  updateRelatedWork: { name: "updateRelatedWork", change: "update" },
  deleteAndReplaceVersion: { name: "deleteAndReplaceVersion", change: "delete" },
  getVersionUnresolvedIssues: { name: "getVersionUnresolvedIssues" },
  deleteRelatedWork: { name: "deleteRelatedWork", change: "delete" },

  // Project email
  getProjectEmail: { name: "getProjectEmail" },
  updateProjectEmail: { name: "updateProjectEmail", change: "update" },

  // Project permission schemes
  getProjectIssueSecurityScheme: { name: "getProjectIssueSecurityScheme" },
  getAssignedPermissionScheme: { name: "getAssignedPermissionScheme" },
  assignPermissionScheme: { name: "assignPermissionScheme", change: "update" },
  getSecurityLevelsForProject: { name: "getSecurityLevelsForProject" },

  // Project categories
  getAllProjectCategories: { name: "getAllProjectCategories" },
  createProjectCategory: { name: "createProjectCategory", change: "create" },
  removeProjectCategory: { name: "removeProjectCategory", change: "delete" },
  getProjectCategoryById: { name: "getProjectCategoryById" },
  updateProjectCategory: { name: "updateProjectCategory", change: "update" },

  // Project key and name validation
  validateProjectKey: { name: "validateProjectKey" },
  getValidProjectKey: { name: "getValidProjectKey" },
  getValidProjectName: { name: "getValidProjectName" },

  // Issue resolutions
  getResolutions: { name: "getResolutions" },
  createResolution: { name: "createResolution", change: "create" },
  setDefaultResolution: { name: "setDefaultResolution", change: "update" },
  moveResolutions: { name: "moveResolutions", change: "update" },
  searchResolutions: { name: "searchResolutions" },
  deleteResolution: { name: "deleteResolution", change: "delete" },
  getResolution: { name: "getResolution" },
  updateResolution: { name: "updateResolution", change: "update" },

  // Screen tabs
  getBulkScreenTabs: { name: "getBulkScreenTabs" },
  getAllScreenTabs: { name: "getAllScreenTabs" },
  addScreenTab: { name: "addScreenTab", change: "create" },
  deleteScreenTab: { name: "deleteScreenTab", change: "delete" },
  renameScreenTab: { name: "renameScreenTab", change: "update" },
  moveScreenTab: { name: "moveScreenTab", change: "update" },

  // Screen tab fields
  getAllScreenTabFields: { name: "getAllScreenTabFields" },
  addScreenTabField: { name: "addScreenTabField", change: "update" },
  removeScreenTabField: { name: "removeScreenTabField", change: "delete" },
  moveScreenTabField: { name: "moveScreenTabField", change: "update" },

  // Screen schemes
  getScreenSchemes: { name: "getScreenSchemes" },
  createScreenScheme: { name: "createScreenScheme", change: "create" },
  deleteScreenScheme: { name: "deleteScreenScheme", change: "delete" },
  updateScreenScheme: { name: "updateScreenScheme", change: "update" },

  // Server info
  getServerInfo: { name: "getServerInfo" },

  // Issue navigator settings
  getIssueNavigatorDefaultColumns: { name: "getIssueNavigatorDefaultColumns" },
  setIssueNavigatorDefaultColumns: { name: "setIssueNavigatorDefaultColumns", change: "update" },

  // Workflow statuses
  getStatuses: { name: "getStatuses" },
  getStatus: { name: "getStatus" },

  // Workflow status categories
  getStatusCategories: { name: "getStatusCategories" },
  getStatusCategory: { name: "getStatusCategory" },

  // Status
  deleteStatusesById: { name: "deleteStatusesById", change: "delete" },
  getStatusesById: { name: "getStatusesById" },
  createStatuses: { name: "createStatuses", change: "create" },
  updateStatuses: { name: "updateStatuses", change: "update" },
  getStatusesByName: { name: "getStatusesByName" },
  search: { name: "search" },
  getProjectIssueTypeUsagesForStatus: { name: "getProjectIssueTypeUsagesForStatus" },
  getProjectUsagesForStatus: { name: "getProjectUsagesForStatus" },
  getWorkflowUsagesForStatus: { name: "getWorkflowUsagesForStatus" },

  // Tasks
  getTask: { name: "getTask" },
  cancelTask: { name: "cancelTask", change: "update" },

  // Users
  removeUser: { name: "removeUser", change: "delete" },
  getUser: { name: "getUser" },
  createUser: { name: "createUser", change: "create" },
  bulkGetUsers: { name: "bulkGetUsers" },
  bulkGetUsersMigration: { name: "bulkGetUsersMigration" },
  resetUserColumns: { name: "resetUserColumns", change: "delete" },
  getUserDefaultColumns: { name: "getUserDefaultColumns" },
  setUserColumns: { name: "setUserColumns", change: "update" },
  getUserGroups: { name: "getUserGroups" },
  getAllUsersDefault: { name: "getAllUsersDefault" },
  getAllUsers: { name: "getAllUsers" },

  // User search
  findBulkAssignableUsers: { name: "findBulkAssignableUsers" },
  findAssignableUsers: { name: "findAssignableUsers" },
  findUsersWithAllPermissions: { name: "findUsersWithAllPermissions" },
  findUsersForPicker: { name: "findUsersForPicker" },
  findUsers: { name: "findUsers" },
  findUsersByQuery: { name: "findUsersByQuery" },
  findUserKeysByQuery: { name: "findUserKeysByQuery" },
  findUsersWithBrowsePermission: { name: "findUsersWithBrowsePermission" },

  // User properties
  getUserPropertyKeys: { name: "getUserPropertyKeys" },
  deleteUserProperty: { name: "deleteUserProperty", change: "delete" },
  getUserProperty: { name: "getUserProperty" },
  setUserProperty: { name: "setUserProperty", change: "update" },

  // Webhooks
  deleteWebhookById: { name: "deleteWebhookById", change: "delete" },
  getDynamicWebhooksForApp: { name: "getDynamicWebhooksForApp" },
  registerDynamicWebhooks: { name: "registerDynamicWebhooks", change: "create" },
  refreshWebhooks: { name: "refreshWebhooks", change: "update" },

  // Workflows
  readWorkflowFromHistory: { name: "readWorkflowFromHistory", change: "read" },
  listWorkflowHistory: { name: "listWorkflowHistory", change: "read" },
  getWorkflowsPaginated: { name: "getWorkflowsPaginated" },
  deleteInactiveWorkflow: { name: "deleteInactiveWorkflow", change: "delete" },
  getWorkflowProjectIssueTypeUsages: { name: "getWorkflowProjectIssueTypeUsages" },
  getProjectUsagesForWorkflow: { name: "getProjectUsagesForWorkflow" },
  getWorkflowSchemeUsagesForWorkflow: { name: "getWorkflowSchemeUsagesForWorkflow" },
  readWorkflows: { name: "readWorkflows", change: "read" },
  workflowCapabilities: { name: "workflowCapabilities" },
  copyWorkflow: { name: "copyWorkflow", change: "create" },
  createWorkflows: { name: "createWorkflows", change: "create" },
  validateCreateWorkflows: { name: "validateCreateWorkflows", change: "read" },
  getDefaultEditor: { name: "getDefaultEditor" },
  readWorkflowPreviews: { name: "readWorkflowPreviews", change: "read" },
  searchWorkflows: { name: "searchWorkflows" },
  updateWorkflows: { name: "updateWorkflows", change: "update" },
  validateUpdateWorkflows: { name: "validateUpdateWorkflows", change: "read" },

  // Workflow transition rules
  getWorkflowTransitionRuleConfigurations: { name: "getWorkflowTransitionRuleConfigurations" },
  updateWorkflowTransitionRuleConfigurations: {
    name: "updateWorkflowTransitionRuleConfigurations",
    change: "update",
  },

  // Workflow schemes
  getAllWorkflowSchemes: { name: "getAllWorkflowSchemes" },
  createWorkflowScheme: { name: "createWorkflowScheme", change: "create" },
  switchWorkflowSchemeForProject: { name: "switchWorkflowSchemeForProject", change: "update" },
  readWorkflowSchemes: { name: "readWorkflowSchemes", change: "read" },
  updateSchemes: { name: "updateSchemes", change: "update" },
  getRequiredWorkflowSchemeMappings: { name: "getRequiredWorkflowSchemeMappings", change: "read" },
  deleteWorkflowScheme: { name: "deleteWorkflowScheme", change: "delete" },
  getWorkflowScheme: { name: "getWorkflowScheme" },
  updateWorkflowScheme: { name: "updateWorkflowScheme", change: "update" },
  deleteDefaultWorkflow: { name: "deleteDefaultWorkflow", change: "delete" },
  getDefaultWorkflow: { name: "getDefaultWorkflow" },
  updateDefaultWorkflow: { name: "updateDefaultWorkflow", change: "update" },
  deleteWorkflowSchemeIssueType: { name: "deleteWorkflowSchemeIssueType", change: "delete" },
  getWorkflowSchemeIssueType: { name: "getWorkflowSchemeIssueType" },
  setWorkflowSchemeIssueType: { name: "setWorkflowSchemeIssueType", change: "update" },
  deleteWorkflowMapping: { name: "deleteWorkflowMapping", change: "delete" },
  getWorkflow: { name: "getWorkflow" },
  updateWorkflowMapping: { name: "updateWorkflowMapping", change: "update" },
  getProjectUsagesForWorkflowScheme: { name: "getProjectUsagesForWorkflowScheme" },

  // Workflow scheme project associations
  getWorkflowSchemeProjectAssociations: { name: "getWorkflowSchemeProjectAssociations" },
  assignSchemeToProject: { name: "assignSchemeToProject", change: "update" },

  // Workflow scheme drafts
  createWorkflowSchemeDraftFromParent: {
    name: "createWorkflowSchemeDraftFromParent",
    change: "create",
  },
  deleteWorkflowSchemeDraft: { name: "deleteWorkflowSchemeDraft", change: "delete" },
  getWorkflowSchemeDraft: { name: "getWorkflowSchemeDraft" },
  updateWorkflowSchemeDraft: { name: "updateWorkflowSchemeDraft", change: "update" },
  deleteDraftDefaultWorkflow: { name: "deleteDraftDefaultWorkflow", change: "delete" },
  getDraftDefaultWorkflow: { name: "getDraftDefaultWorkflow" },
  updateDraftDefaultWorkflow: { name: "updateDraftDefaultWorkflow", change: "update" },
  deleteWorkflowSchemeDraftIssueType: {
    name: "deleteWorkflowSchemeDraftIssueType",
    change: "delete",
  },
  getWorkflowSchemeDraftIssueType: { name: "getWorkflowSchemeDraftIssueType" },
  setWorkflowSchemeDraftIssueType: { name: "setWorkflowSchemeDraftIssueType", change: "update" },
  publishDraftWorkflowScheme: { name: "publishDraftWorkflowScheme", change: "update" },
  deleteDraftWorkflowMapping: { name: "deleteDraftWorkflowMapping", change: "delete" },
  getDraftWorkflow: { name: "getDraftWorkflow" },
  updateDraftWorkflowMapping: { name: "updateDraftWorkflowMapping", change: "update" },

  // Jira Software: Backlog
  moveIssuesToBacklog: { name: "moveIssuesToBacklog", change: "update" },
  moveIssuesToBacklogForBoard: { name: "moveIssuesToBacklogForBoard", change: "update" },

  // Jira Software: Board
  getAllBoards: { name: "getAllBoards" },
  createBoard: { name: "createBoard", change: "create" },
  getBoardByFilterId: { name: "getBoardByFilterId" },
  deleteBoard: { name: "deleteBoard", change: "delete" },
  getBoard: { name: "getBoard" },
  getIssuesForBacklog: { name: "getIssuesForBacklog" },
  getIssuesForBacklogJSIS: { name: "getIssuesForBacklogJSIS" },
  getApproximateIssueCountForBacklog: { name: "getApproximateIssueCountForBacklog" },
  getBoardConfiguration: { name: "getBoardConfiguration" },
  getEpics: { name: "getEpics" },
  getIssuesWithoutEpicForBoard: { name: "getIssuesWithoutEpicForBoard" },
  getIssuesWithoutEpicForBoardJSIS: { name: "getIssuesWithoutEpicForBoardJSIS" },
  getBoardIssuesForEpic: { name: "getBoardIssuesForEpic" },
  getBoardIssuesForEpicJSIS: { name: "getBoardIssuesForEpicJSIS" },
  getFeaturesForBoard: { name: "getFeaturesForBoard" },
  toggleFeatures: { name: "toggleFeatures", change: "update" },
  getIssuesForBoard: { name: "getIssuesForBoard" },
  moveIssuesToBoard: { name: "moveIssuesToBoard", change: "update" },
  getIssuesForBoardJSIS: { name: "getIssuesForBoardJSIS" },
  getApproximateIssueCountForBoard: { name: "getApproximateIssueCountForBoard" },
  getProjects: { name: "getProjects" },
  getProjectsFull: { name: "getProjectsFull" },
  getBoardPropertyKeys: { name: "getBoardPropertyKeys" },
  deleteBoardProperty: { name: "deleteBoardProperty", change: "delete" },
  getBoardProperty: { name: "getBoardProperty" },
  setBoardProperty: { name: "setBoardProperty", change: "update" },
  getAllQuickFilters: { name: "getAllQuickFilters" },
  getQuickFilter: { name: "getQuickFilter" },
  getReportsForBoard: { name: "getReportsForBoard" },
  getAllSprints: { name: "getAllSprints" },
  getBoardIssuesForSprint: { name: "getBoardIssuesForSprint" },
  getBoardIssuesForSprintJSIS: { name: "getBoardIssuesForSprintJSIS" },
  getAllVersions: { name: "getAllVersions" },

  // Jira Software: Epic
  getIssuesWithoutEpic: { name: "getIssuesWithoutEpic" },
  removeIssuesFromEpic: { name: "removeIssuesFromEpic", change: "update" },
  getIssuesWithoutEpicJSIS: { name: "getIssuesWithoutEpicJSIS" },
  getEpic: { name: "getEpic" },
  partiallyUpdateEpic: { name: "partiallyUpdateEpic", change: "update" },
  getIssuesForEpic: { name: "getIssuesForEpic" },
  moveIssuesToEpic: { name: "moveIssuesToEpic", change: "update" },
  getIssuesForEpicJSIS: { name: "getIssuesForEpicJSIS" },
  rankEpics: { name: "rankEpics", change: "update" },

  // Jira Software: Issue
  rankIssues: { name: "rankIssues", change: "update" },
  getAgileIssue: { name: "getAgileIssue" },
  getIssueEstimationForBoard: { name: "getIssueEstimationForBoard" },
  estimateIssueForBoard: { name: "estimateIssueForBoard", change: "update" },

  // Jira Software: Sprint
  createSprint: { name: "createSprint", change: "create" },
  deleteSprint: { name: "deleteSprint", change: "delete" },
  getSprint: { name: "getSprint" },
  partiallyUpdateSprint: { name: "partiallyUpdateSprint", change: "update" },
  updateSprint: { name: "updateSprint", change: "update" },
  getIssuesForSprint: { name: "getIssuesForSprint" },
  moveIssuesToSprintAndRank: { name: "moveIssuesToSprintAndRank", change: "update" },
  getIssuesForSprintJSIS: { name: "getIssuesForSprintJSIS" },
  getPropertiesKeys: { name: "getPropertiesKeys" },
  deleteProperty: { name: "deleteProperty", change: "delete" },
  getProperty: { name: "getProperty" },
  setProperty: { name: "setProperty", change: "update" },
  swapSprint: { name: "swapSprint", change: "update" },
} satisfies Record<string, { name: string; change?: Change | "read"; form?: object }>;
