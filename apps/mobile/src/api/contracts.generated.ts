// 自动生成，勿手改。生成命令：npm run generate:contracts

export type AgentListQueryStatus = "" | "all" | "active" | "inactive";

export type AgentCreateInputKind = "business" | "manager";

export type AgentCreateInputStatus = "active" | "inactive";

export type AgentUsageQueryBy = "agent" | "model" | "task" | "provider" | "round";

export type AgentUsageQueryPeriod = "today" | "7d" | "30d";

export type TeamCreateInputStatus = "active" | "inactive";

export type WorkflowCreateInputNodesItemType = "process" | "condition";

export type WorkflowCreateInputEdgesItemSourcePort = "top" | "right" | "bottom" | "left";

export type WorkflowCreateInputEdgesItemTargetPort = "top" | "right" | "bottom" | "left";

export type TaskListQueryStatus =
  | ""
  | "all"
  | "active"
  | "interrupted"
  | "backlog"
  | "planning"
  | "running"
  | "awaiting_human"
  | "review"
  | "awaiting_acceptance"
  | "paused"
  | "blocked"
  | "failed"
  | "done"
  | "cancelled";

export type TaskProgressQueryView = "compact" | "summary";

export type AutomationListQueryStatus = "all" | "enabled" | "disabled";

export type AutomationTriggersQueryStatus =
  | "all"
  | "running"
  | "planning"
  | "review"
  | "paused"
  | "awaiting_acceptance"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped";

export type ChatCreateInputKind = "agent" | "group";

export type RuntimeModelsQueryProvider =
  | "claude-code"
  | "codex"
  | "dsh"
  | "cursor"
  | "gemini"
  | "qwen"
  | "kimi"
  | "pi"
  | "opencode"
  | "antigravity"
  | "grok"
  | "muse"
  | "trae"
  | "qoder";

export type RuntimeModelsQueryRefresh = true;

export type PluginListQueryUsage = "all" | "unused";

export type McpToolsInputOauth = "authorize" | "reauthorize" | "logout";

export type StorageCleanInputTarget = "database" | "extensions" | "hidden-artifacts" | "logs";

export type NotificationUpdateInputReminderHours = 0 | 4 | 12 | 24;

export type AgentListInput = Record<string, never>;

export type AgentListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: AgentListQueryStatus;
  role?: string;
  team?: string;
};

export type AgentGetInput = Record<string, never>;

export type AgentGetQuery = Record<string, never>;

export type AgentCreateInput = {
  name: string;
  kind?: AgentCreateInputKind;
  description?: string;
  systemPrompt?: string;
  roleIds?: Array<string>;
  capabilities?: Array<string>;
  status?: AgentCreateInputStatus;
  runtime?: {
    environment?: Array<{
      name: string;
      value?: string;
    }>;
    profileId?: string;
    modelOverride?: string;
    effortOverride?: string;
    extensionSelection?: {
      pluginIds: Array<string>;
      mcpIds: Array<string>;
    };
  };
};

export type AgentCreateQuery = Record<string, never>;

export type AgentUpdateInput = {
  name?: string;
  kind?: AgentCreateInputKind;
  description?: string;
  systemPrompt?: string;
  roleIds?: Array<string>;
  capabilities?: Array<string>;
  status?: AgentCreateInputStatus;
  runtime?: {
    environment?: Array<{
      name: string;
      value?: string;
    }>;
    profileId?: string;
    modelOverride?: string;
    effortOverride?: string;
    extensionSelection?: {
      pluginIds: Array<string>;
      mcpIds: Array<string>;
    };
  };
};

export type AgentUpdateQuery = Record<string, never>;

export type AgentDeleteInput = Record<string, never>;

export type AgentDeleteQuery = Record<string, never>;

export type AgentMemoriesInput = Record<string, never>;

export type AgentMemoriesQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
};

export type AgentUpdateMemoryInput = {
  content: string;
};

export type AgentUpdateMemoryQuery = Record<string, never>;

export type AgentDeleteMemoryInput = Record<string, never>;

export type AgentDeleteMemoryQuery = Record<string, never>;

export type AgentUsageInput = Record<string, never>;

export type AgentUsageQuery = {
  from?: string;
  to?: string;
  by?: AgentUsageQueryBy;
  period?: AgentUsageQueryPeriod;
};

export type RoleListInput = Record<string, never>;

export type RoleListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
};

export type RoleGetInput = Record<string, never>;

export type RoleGetQuery = Record<string, never>;

export type RoleCreateInput = {
  extensionSelection?: {
    pluginIds: Array<string>;
    mcpIds: Array<string>;
  };
  name: string;
  prompt: string;
};

export type RoleCreateQuery = Record<string, never>;

export type RoleUpdateInput = {
  extensionSelection?: {
    pluginIds: Array<string>;
    mcpIds: Array<string>;
  };
  name?: string;
  prompt?: string;
};

export type RoleUpdateQuery = Record<string, never>;

export type RoleDeleteInput = Record<string, never>;

export type RoleDeleteQuery = Record<string, never>;

export type TeamListInput = Record<string, never>;

export type TeamListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: AgentListQueryStatus;
};

export type TeamGetInput = Record<string, never>;

export type TeamGetQuery = Record<string, never>;

export type TeamCreateInput = {
  name: string;
  mission?: string;
  memberAgentIds: Array<string>;
  status?: TeamCreateInputStatus;
};

export type TeamCreateQuery = Record<string, never>;

export type TeamUpdateInput = {
  name?: string;
  mission?: string;
  memberAgentIds?: Array<string>;
  status?: TeamCreateInputStatus;
};

export type TeamUpdateQuery = Record<string, never>;

export type TeamDeleteInput = Record<string, never>;

export type TeamDeleteQuery = Record<string, never>;

export type WorkflowListInput = Record<string, never>;

export type WorkflowListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
};

export type WorkflowGetInput = Record<string, never>;

export type WorkflowGetQuery = Record<string, never>;

export type WorkflowCreateInput = {
  name: string;
  description?: string;
  nodes: Array<{
    id?: string;
    type?: WorkflowCreateInputNodesItemType;
    title: string;
    description?: string;
    staffingGuidance?: string;
    position?: {
      x: number;
      y: number;
    };
    dependsOn?: Array<string>;
    handoffFrom?: Array<string>;
    deliverable?: string;
    artifactPaths?: Array<string>;
  }>;
  edges?: Array<{
    id?: string;
    source: string;
    target: string;
    sourcePort?: WorkflowCreateInputEdgesItemSourcePort;
    targetPort?: WorkflowCreateInputEdgesItemTargetPort;
    condition?: string;
    description?: string;
    dependency?: boolean;
    handoff?: boolean;
  }>;
};

export type WorkflowCreateQuery = Record<string, never>;

export type WorkflowUpdateInput = {
  name: string;
  description?: string;
  nodes: Array<{
    id?: string;
    type?: WorkflowCreateInputNodesItemType;
    title: string;
    description?: string;
    staffingGuidance?: string;
    position?: {
      x: number;
      y: number;
    };
    dependsOn?: Array<string>;
    handoffFrom?: Array<string>;
    deliverable?: string;
    artifactPaths?: Array<string>;
  }>;
  edges?: Array<{
    id?: string;
    source: string;
    target: string;
    sourcePort?: WorkflowCreateInputEdgesItemSourcePort;
    targetPort?: WorkflowCreateInputEdgesItemTargetPort;
    condition?: string;
    description?: string;
    dependency?: boolean;
    handoff?: boolean;
  }>;
};

export type WorkflowUpdateQuery = Record<string, never>;

export type WorkflowDeleteInput = Record<string, never>;

export type WorkflowDeleteQuery = Record<string, never>;

export type TaskListInput = Record<string, never>;

export type TaskListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  project?: string;
  status?: TaskListQueryStatus;
  archived?: boolean;
  workflow?: string;
};

export type TaskGetInput = Record<string, never>;

export type TaskGetQuery = Record<string, never>;

export type TaskCreateInput = {
  managerAgentId: string;
  title: string;
  objective: string;
  memberAgentIds?: Array<string>;
  teamIds?: Array<string>;
  workflowTemplateId?: string | null;
  projectId?: string | null;
  attachmentIds?: Array<string>;
  newProject?: {
    name: string;
  };
  sourceChat?: {
    conversationId: string;
    messageId: string;
  };
};

export type TaskCreateQuery = Record<string, never>;

export type TaskProjectsInput = Record<string, never>;

export type TaskProjectsQuery = Record<string, never>;

export type TaskCreateProjectInput = {
  name: string;
};

export type TaskCreateProjectQuery = Record<string, never>;

export type TaskUpdateProjectInput = {
  name?: string;
  archived?: boolean;
};

export type TaskUpdateProjectQuery = Record<string, never>;

export type TaskMoveInput = {
  taskIds: Array<string>;
  projectId: string | null;
};

export type TaskMoveQuery = Record<string, never>;

export type TaskUpdateInput = {
  managerAgentId?: string;
  title?: string;
  objective?: string;
  memberAgentIds?: Array<string>;
  teamIds?: Array<string>;
  workflowTemplateId?: string | null;
  projectId?: string | null;
  attachmentIds?: Array<string>;
  newProject?: {
    name: string;
  };
};

export type TaskUpdateQuery = Record<string, never>;

export type TaskStartInput = Record<string, never>;

export type TaskStartQuery = Record<string, never>;

export type TaskTerminateInput = {
  reason?: string;
};

export type TaskTerminateQuery = Record<string, never>;

export type TaskDeleteInput = Record<string, never>;

export type TaskDeleteQuery = Record<string, never>;

export type TaskProgressInput = Record<string, never>;

export type TaskProgressQuery = {
  view?: TaskProgressQueryView;
};

export type TaskTimelineInput = Record<string, never>;

export type TaskTimelineQuery = {
  before?: string;
  limit?: number;
  at?: string;
  kind?: string;
  runtime?: boolean;
};

export type TaskCollaborationInput = Record<string, never>;

export type TaskCollaborationQuery = {
  before?: string;
  limit?: number;
  human?: boolean;
};

export type TaskQuestionsInput = Record<string, never>;

export type TaskQuestionsQuery = {
  view?: TaskProgressQueryView;
};

export type TaskMessageInput = {
  attachmentIds?: Array<string>;
  clientRequestId?: string;
  content?: string;
  resumeExecution?: boolean;
  recipientAgentId?: string;
  recipientAgentIds?: Array<string>;
  selectedIndices?: Array<number>;
  answers?: Array<{
    content?: string;
    selectedIndices?: Array<number>;
    attachmentIndices?: Array<number>;
  }>;
  replyToMessageId?: string;
};

export type TaskMessageQuery = Record<string, never>;

export type TaskReplyInput = {
  attachmentIds?: Array<string>;
  clientRequestId?: string;
  content?: string;
  resumeExecution?: boolean;
  recipientAgentId?: string;
  recipientAgentIds?: Array<string>;
  selectedIndices?: Array<number>;
  answers?: Array<{
    content?: string;
    selectedIndices?: Array<number>;
    attachmentIndices?: Array<number>;
  }>;
  replyToMessageId?: string;
};

export type TaskReplyQuery = Record<string, never>;

export type TaskArtifactsInput = Record<string, never>;

export type TaskArtifactsQuery = {
  before?: string;
  limit?: number;
};

export type TaskMembersInput = {
  memberAgentIds: Array<string>;
};

export type TaskMembersQuery = {
  view?: TaskProgressQueryView;
};

export type TaskPauseInput = {
  reason?: string;
};

export type TaskPauseQuery = Record<string, never>;

export type TaskResumeInput = Record<string, never>;

export type TaskResumeQuery = Record<string, never>;

export type TaskRetryNowInput = Record<string, never>;

export type TaskRetryNowQuery = Record<string, never>;

export type TaskRetryFailedNodeInput = {
  workflowNodeId: string;
};

export type TaskRetryFailedNodeQuery = Record<string, never>;

export type TaskRetryOrchestrationInput = Record<string, never>;

export type TaskRetryOrchestrationQuery = Record<string, never>;

export type TaskPinInput = Record<string, never>;

export type TaskPinQuery = Record<string, never>;

export type TaskUnpinInput = Record<string, never>;

export type TaskUnpinQuery = Record<string, never>;

export type TaskArchiveInput = Record<string, never>;

export type TaskArchiveQuery = Record<string, never>;

export type TaskUnarchiveInput = Record<string, never>;

export type TaskUnarchiveQuery = Record<string, never>;

export type TaskConsoleInput = Record<string, never>;

export type TaskConsoleQuery = {
  agentId?: string;
  before?: string;
  limit?: number;
  traceId?: string;
};

export type TaskStopExecutionInput = {
  traceId: string;
};

export type TaskStopExecutionQuery = Record<string, never>;

export type TaskConsoleContentInput = Record<string, never>;

export type TaskConsoleContentQuery = Record<string, never>;

export type TaskFilesInput = Record<string, never>;

export type TaskFilesQuery = {
  path?: string;
  offset?: number;
};

export type TaskFileInput = Record<string, never>;

export type TaskFileQuery = {
  path: string;
  raw?: boolean;
  download?: boolean;
  media?: boolean;
  maxBytes?: number;
};

export type TaskDownloadInput = Record<string, never>;

export type TaskDownloadQuery = {
  path: string;
  raw?: boolean;
  download?: boolean;
  media?: boolean;
  maxBytes?: number;
};

export type TaskChangesInput = Record<string, never>;

export type TaskChangesQuery = {
  path?: string;
  full?: boolean;
};

export type TaskDiffInput = Record<string, never>;

export type TaskDiffQuery = {
  path?: string;
  full?: boolean;
};

export type TaskAttachmentInput = Record<string, never>;

export type TaskAttachmentQuery = {
  preview?: boolean;
  thumbnail?: boolean;
};

export type TaskArtifactInput = Record<string, never>;

export type TaskArtifactQuery = Record<string, never>;

export type TaskUsageInput = Record<string, never>;

export type TaskUsageQuery = {
  from?: string;
  to?: string;
  by?: AgentUsageQueryBy;
  period?: AgentUsageQueryPeriod;
  run?: string;
};

export type AutomationListInput = Record<string, never>;

export type AutomationListQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: AutomationListQueryStatus;
};

export type AutomationGetInput = Record<string, never>;

export type AutomationGetQuery = Record<string, never>;

export type AutomationCreateInput = {
  managerAgentId: string;
  title: string;
  objective: string;
  memberAgentIds?: Array<string>;
  teamIds?: Array<string>;
  workflowTemplateId?: string | null;
  cron: string;
  enabled?: boolean;
};

export type AutomationCreateQuery = Record<string, never>;

export type AutomationUpdateInput = {
  managerAgentId?: string;
  title?: string;
  objective?: string;
  memberAgentIds?: Array<string>;
  teamIds?: Array<string>;
  workflowTemplateId?: string | null;
  cron?: string;
  enabled?: boolean;
};

export type AutomationUpdateQuery = Record<string, never>;

export type AutomationDeleteInput = Record<string, never>;

export type AutomationDeleteQuery = Record<string, never>;

export type AutomationTriggerInput = Record<string, never>;

export type AutomationTriggerQuery = Record<string, never>;

export type AutomationTriggersInput = Record<string, never>;

export type AutomationTriggersQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: AutomationTriggersQueryStatus;
};

export type AutomationUsageInput = Record<string, never>;

export type AutomationUsageQuery = {
  from?: string;
  to?: string;
  by?: AgentUsageQueryBy;
  period?: AgentUsageQueryPeriod;
};

export type ChatListInput = Record<string, never>;

export type ChatListQuery = {
  page?: number;
};

export type ChatGetInput = Record<string, never>;

export type ChatGetQuery = {
  before?: string;
  limit?: number;
  since?: string;
};

export type ChatCreateInput = {
  kind: ChatCreateInputKind;
  parentId?: string;
  targetId?: string;
  name?: string;
  memberAgentIds?: Array<string>;
};

export type ChatCreateQuery = Record<string, never>;

export type ChatUpdateInput = {
  name?: string;
  memberAgentIds?: Array<string>;
};

export type ChatUpdateQuery = Record<string, never>;

export type ChatDeleteInput = Record<string, never>;

export type ChatDeleteQuery = Record<string, never>;

export type ChatMessageInput = {
  attachmentIds?: Array<string>;
  clientRequestId: string;
  content?: string;
  audienceRevision?: string;
  mentionAgentIds?: Array<string>;
};

export type ChatMessageQuery = Record<string, never>;

export type ChatReadInput = {
  messageId: string;
};

export type ChatReadQuery = Record<string, never>;

export type ChatRetryInput = Record<string, never>;

export type ChatRetryQuery = Record<string, never>;

export type ChatConsoleInput = Record<string, never>;

export type ChatConsoleQuery = {
  agentId?: string;
  before?: string;
  limit?: number;
};

export type ChatStopDiscussionInput = {
  messageId: string;
};

export type ChatStopDiscussionQuery = Record<string, never>;

export type ChatStopExecutionInput = {
  traceId: string;
};

export type ChatStopExecutionQuery = Record<string, never>;

export type ChatConsoleContentInput = Record<string, never>;

export type ChatConsoleContentQuery = Record<string, never>;

export type ChatAttachmentInput = Record<string, never>;

export type ChatAttachmentQuery = {
  preview?: boolean;
  thumbnail?: boolean;
};

export type RuntimeListInput = Record<string, never>;

export type RuntimeListQuery = Record<string, never>;

export type RuntimeGetInput = Record<string, never>;

export type RuntimeGetQuery = Record<string, never>;

export type RuntimeUpdateInput = {
  environment?: Array<{
    name: string;
    value?: string;
  }>;
  enabled?: boolean;
  model?: string;
  effort?: string;
};

export type RuntimeUpdateQuery = Record<string, never>;

export type RuntimeTestInput = Record<string, never>;

export type RuntimeTestQuery = Record<string, never>;

export type RuntimeUpdateStatusInput = Record<string, never>;

export type RuntimeUpdateStatusQuery = Record<string, never>;

export type RuntimeCheckUpdateInput = Record<string, never>;

export type RuntimeCheckUpdateQuery = Record<string, never>;

export type RuntimeUpgradeInput = Record<string, never>;

export type RuntimeUpgradeQuery = Record<string, never>;

export type RuntimeModelsInput = Record<string, never>;

export type RuntimeModelsQuery = {
  provider: RuntimeModelsQueryProvider;
  refresh?: RuntimeModelsQueryRefresh;
};

export type PluginCheckCompatibilityInput = Record<string, never>;

export type PluginCheckCompatibilityQuery = Record<string, never>;

export type PluginListInput = Record<string, never>;

export type PluginListQuery = {
  page?: number;
  search?: string;
  usage?: PluginListQueryUsage;
  online?: boolean;
};

export type PluginGetInput = Record<string, never>;

export type PluginGetQuery = Record<string, never>;

export type PluginImportInput = {
  url?: string;
  path?: string;
  catalogId?: string;
  catalogRevision?: string;
};

export type PluginImportQuery = Record<string, never>;

export type PluginDeleteInput = Record<string, never>;

export type PluginDeleteQuery = Record<string, never>;

export type PluginUpdatesInput = Record<string, never>;

export type PluginUpdatesQuery = Record<string, never>;

export type PluginCheckUpdatesInput = Record<string, never>;

export type PluginCheckUpdatesQuery = Record<string, never>;

export type McpCheckCompatibilityInput = Record<string, never>;

export type McpCheckCompatibilityQuery = Record<string, never>;

export type McpListInput = Record<string, never>;

export type McpListQuery = {
  page?: number;
  search?: string;
  usage?: PluginListQueryUsage;
  online?: boolean;
};

export type McpImportInput = {
  catalogId: string;
  catalogRevision?: string;
};

export type McpImportQuery = Record<string, never>;

export type McpGetInput = Record<string, never>;

export type McpGetQuery = Record<string, never>;

export type McpCreateInput = {
  name: string;
  description: string;
  content: string;
};

export type McpCreateQuery = Record<string, never>;

export type McpUpdateInput = {
  name?: string;
  description?: string;
  content?: string;
};

export type McpUpdateQuery = Record<string, never>;

export type McpDeleteInput = Record<string, never>;

export type McpDeleteQuery = Record<string, never>;

export type McpToolsInput = {
  oauth?: McpToolsInputOauth;
  refresh?: boolean;
};

export type McpToolsQuery = Record<string, never>;

export type StorageGetInput = Record<string, never>;

export type StorageGetQuery = Record<string, never>;

export type StorageUpdateInput = {
  workspaceRoot: string;
  clearTaskHistory?: boolean;
};

export type StorageUpdateQuery = Record<string, never>;

export type StorageUsageInput = Record<string, never>;

export type StorageUsageQuery = Record<string, never>;

export type StorageCleanInput = {
  target: StorageCleanInputTarget;
  olderThanDays?: number;
};

export type StorageCleanQuery = Record<string, never>;

export type NotificationGetInput = Record<string, never>;

export type NotificationGetQuery = Record<string, never>;

export type NotificationUpdateInput = {
  events?: {
    "run.awaiting_human"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "run.awaiting_acceptance"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "run.failed"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "run.completed"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "communication.failed"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "communication.message"?: {
      desktop?: boolean;
      push?: boolean;
    };
    "attention.reminder"?: {
      desktop?: boolean;
      push?: boolean;
    };
  };
  reminderHours?: NotificationUpdateInputReminderHours;
  showNames?: boolean;
};

export type NotificationUpdateQuery = Record<string, never>;

export type AuthLoginInput = {
  username: string;
  password: string;
};

export type AuthLoginQuery = Record<string, never>;

export type AuthStatusInput = Record<string, never>;

export type AuthStatusQuery = Record<string, never>;

export type AuthLogoutInput = Record<string, never>;

export type AuthLogoutQuery = Record<string, never>;

export type UsageGetInput = Record<string, never>;

export type UsageGetQuery = {
  from?: string;
  to?: string;
  by?: AgentUsageQueryBy;
  period?: AgentUsageQueryPeriod;
};
