import { agent, migrateAcceptanceCriteria, runtime, workflow } from "./inputs.mjs";
import { clone, humanMember, now } from "./shared.mjs";

const exampleWorkflow = {
  id: "content_delivery",
  name: "内容交付",
  description: "从可信材料整理简报、创作内容，再独立审校。",
  nodes: [
    {
      id: "content_brief",
      title: "内容简报与验收标准",
      staffingGuidance: "选择能梳理受众、事实边界与验收标准的成员。",
      dependsOn: [],
      deliverable: "交付内容简报，列出输入事实、未知事项与验收标准。",
      artifactPaths: ["docs/content-brief/"],
    },
    {
      id: "content_creation",
      title: "内容创作与编辑",
      staffingGuidance: "选择能依据简报撰写准确清晰内容的成员。",
      dependsOn: ["content_brief"],
      deliverable: "依据内容简报交付可直接审阅的内容稿。",
      artifactPaths: ["docs/content/"],
    },
    {
      id: "content_review",
      title: "内容审校与质量核查",
      staffingGuidance: "选择非作者、能独立核对事实和验收标准的成员。",
      dependsOn: ["content_creation"],
      deliverable: "交付独立审校记录，明确问题、证据和返工建议。",
      artifactPaths: ["docs/content-review/"],
    },
  ],
};

// Normalize workflow definitions from an existing snapshot.
function migrateWorkflowTemplates(value) {
  return (value || []).map((item) => workflow(item, { templateId: item.id, system: item.system, current: true }));
}
const managerId = "system_project_manager";
const agents = [
  agent(
    managerId,
    "项目经理",
    "依据成员交接推进工作流，决定何时提交人类验收；业务判断由对应节点负责。",
    "violet",
    "claude-code",
    "manager",
  ),
  agent("agent_analyst", "内容编辑", "擅长整理可信资料、区分事实与推断并撰写清晰内容。", "cyan", "claude-code"),
  agent(
    "agent_tester",
    "独立审校",
    "独立核对原始材料、事实边界、验收标准和交付文件，明确报告问题。",
    "green",
    "claude-code",
  ),
];

// Map historical step statuses to their execution states.
function legacyStatus(step) {
  return step?.status === "completed"
    ? "completed"
    : step?.status === "failed"
    ? "failed"
    : step?.status === "awaiting_answer"
    ? "waiting_human"
    : ["cancelled", "invalidated", "superseded"].includes(step?.status)
    ? "skipped"
    : ["executing", "ready", "awaiting_review", "retrying"].includes(step?.status)
    ? "running"
    : "queued";
}

// Restore a legacy business snapshot.
function migrate(loaded) {
  if (!loaded) return null;
  const state = clone(loaded), claudeRuntime = (value = {}) => runtime(value);
  for (
    const key of ["agents", "teams", "tasks", "runs", "events", "artifacts", "messages", "decisions", "traces", "roles"]
  ) state[key] ||= [];
  state.workflowTemplates = migrateWorkflowTemplates(state.workflowTemplates);
  state.agents = state.agents.filter((item) => item.id !== "system_reflection_agent");
  for (const item of state.agents) {
    item.runtime = claudeRuntime(item.runtime);
    item.system = Boolean(item.system);
    delete item.role;
  }
  for (const item of state.tasks) {
    item.workspacePath ||= process.cwd();
    item.workflowSnapshot ||= clone(
      state.workflowTemplates.find((template) => template.id === item.workflowTemplateId),
    );
    item.workflowSnapshot = workflow(item.workflowSnapshot, {
      templateId: item.workflowSnapshot.id,
      system: item.workflowSnapshot.system,
    });
    item.managerRuntime = claudeRuntime(item.managerRuntime);
    delete item.reflectionRuntime;
    delete item.reflectionAgentId;
    if (item.archivedAt === undefined) item.archivedAt = item.archived ? item.updatedAt || now() : null;
    delete item.archived;
    item.acceptanceCriteria = migrateAcceptanceCriteria(item.acceptanceCriteria);
  }
  for (const current of state.runs) {
    for (const step of current.steps || []) {
      const traceId = `legacy_trace_${current.id}_${step.id}`;
      if (!state.traces.some((item) => item.id === traceId)) {
        state.traces.push({
          id: traceId,
          runId: current.id,
          workflowNodeId: step.nodeId,
          agentId: step.ownerAgentId,
          status: step.status === "completed" ? "completed" : step.status === "failed" ? "failed" : "legacy",
          startedAt: step.startedAt || null,
          endedAt: step.completedAt || null,
          tracePath: `runs/${current.id}/steps/${step.id}/`,
          inputArtifactIds: [],
          outputArtifactIds: [],
          error: step.error || null,
          legacy: true,
        });
      }
    }
    current.waitingConversationId ||= null;
    current.waitingNodeId ||= null;
    current.waitingAgentId ||= null;
    current.pendingMessageIds ||= [];
    current.deliveryReview ||= current.reflection || null;
    // `currentFocus` is a project-manager decision, not a derived node lifecycle.
    // Keep legacy completed runs neutral: a completed Run has no "current" work.
    current.currentFocus ||= null;
    for (
      const key of [
        "steps",
        "workItems",
        "traceId",
        "agentContexts",
        "artifactIds",
        "loopControls",
        "reflectionCycles",
        "nodeStates",
        "reflectionAgent",
        "reflection",
      ]
    ) delete current[key];
  }
  for (const item of state.traces) {
    if (item.agentId === "system_reflection_agent") {
      item.agentId = state.runs.find((run) => run.id === item.runId)?.manager?.id || managerId;
    }
  }
  for (const item of state.events) {
    if (item.actor?.id === "system_reflection_agent" || item.actor?.name === "交付反思师") {
      const manager = state.runs.find((run) => run.id === item.runId)?.manager;
      item.actor = { type: "agent", id: manager?.id || managerId, name: manager?.name || "项目经理" };
      item.message = item.message?.replace(/交付反思师/g, "项目经理").replace(/独立交付反思/g, "项目经理交付复核")
        .replace(/交付反思/g, "项目经理交付复核");
    }
  }
  for (const item of state.artifacts) {
    item.traceId ||= item.stepId ? `legacy_trace_${item.runId}_${item.stepId}` : null;
    item.category ||= item.name?.startsWith("repos/") ? "code" : "document";
    delete item.stepId;
    delete item.producedByWorkItemId;
    delete item.producedByRevision;
  }
  for (const item of state.messages) {
    item.conversationId ||= item.consultationThreadId ||
      `conversation_${item.runId}_${item.relatedStepId || "general"}`;
    delete item.relatedStepId;
    delete item.consultationThreadId;
  }
  for (const item of state.decisions) {
    delete item.threadId;
    delete item.sourceStepId;
    item.status ||= "confirmed";
  }
  // Retired collections remain opaque stored history; current APIs never project them.
  delete state.consultationThreads;
  return state;
}

// Select the persisted state or seed a fresh workspace with its configuration.
export function initialWorkspaceState(loaded, persistence) {
  const initialState = (loaded?.settings?.installationId ? loaded : migrate(loaded)) || {
    agents: clone(agents),
    teams: [],
    tasks: [],
    workflowTemplates: [workflow(exampleWorkflow, { templateId: exampleWorkflow.id, current: true })],
    runs: [],
    traces: [],
    artifacts: [],
    messages: [],
    decisions: [],
    roles: [],
    events: [{
      id: "evt_welcome",
      type: "workspace.ready",
      runId: null,
      timestamp: now(),
      actor: { type: "system", name: "Baton" },
      message: "工作区已就绪。",
      data: {},
    }],
  };
  if (!loaded) {
    const values = persistence.configurationValues();
    initialState.settings = { ...values.settings, ...initialState.settings };
    for (const key of ["extensionCatalog", "extensionRemovals"]) if (values[key]) initialState[key] = values[key];
  }
  return initialState;
}

// Restore participants only for runs predating installation-scoped snapshots.
export function restoreLegacyRuns(loaded, state, journal, withRoleSnapshot) {
  for (
    const current of loaded?.settings?.installationId
      ? []
      : state.runs.filter((item) => !item.manager || !item.participants || item.failure === undefined)
  ) {
    const task = journal.get("tasks", current.taskId), team = journal.get("teams", task?.teamId);
    current.manager ||= clone(journal.get("agents", managerId));
    current.participants ||= [
      ...(team?.memberAgentIds || [...new Set(Object.values(task?.nodeAssignments || {}))]).map((memberId) =>
        journal.get("agents", memberId)
      ).filter(Boolean).map((item) => ({ ...withRoleSnapshot(clone(item)), type: "agent" })),
      { ...clone(current.manager), type: "agent", kind: "manager" },
      ...(task?.kind === "automation" ? [] : [clone(humanMember)]),
    ];
    current.failure ??= null;
  }
}
