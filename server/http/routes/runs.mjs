// Run membership, workspace queries, collaboration and execution commands.
import { tasks } from "../../../client/contracts/tasks.mjs";
import { collaborationRecords } from "../../../client/console-projections.mjs";
import { executeRun, pauseRun, resumeRun, terminateRun, stopInquiries } from "../../orchestrator.mjs";
import { terminateExecution } from "../../runtime/registry.mjs";
import { sendJson } from "../json.mjs";

/** Update run members. */
function updateRunMembers({ app, body, response, params }) {
  sendJson(response, 200, app.store.updateRunMembers(params.runId, body));
  return true;
}

/** Get timeline. */
async function getTimeline({ app, response, params, query }) {
  const page = app.store.getRunTimeline(params.runId, {
    before: query.before,
    at: query.at,
    kind: query.kind,
    limit: query.limit ?? 30,
    runtime: query.runtime ?? false
  });
  const artifacts = page.items.filter(item => item.kind === 'artifact');
  if (artifacts.length) {
    const task = app.store.getRunTask(params.runId);
    const visible = await app.runFiles.visibleWorkingFiles(task, artifacts.map(item => item.name));
    for (const item of artifacts) item.workspaceVisible = visible.has(item.name);
  }
  sendJson(response, 200, page);
  return true;
}

/** Get artifacts. */
function getArtifacts({ app, response, params, query }) {
  sendJson(
    response,
    200,
    app.store.getRunArtifacts(params.runId, { before: query.before, limit: query.limit ?? 20 })
  );
  return true;
}

/** Get collaboration. */
function getCollaboration({ app, response, params, query }) {
  const { workspace, selected, ...pagination } = app.store.getRunCollaboration(params.runId, {
    before: query.before,
    limit: query.limit ?? 30,
    human: query.human ?? false
  });
  const ids = new Set(selected);
  sendJson(response, 200, { ...pagination, items: collaborationRecords(workspace).filter((item) => ids.has(item.id)) });
  return true;
}

/** Get trace. */
function getTrace({ app, response, params }) {
  sendJson(response, 200, { trace: app.store.getRunTrace(params.runId, params.traceId) });
  return true;
}

/** Get run workspace. */
function getRunWorkspace({ app, response, params, query }) {
  const workspace =
    query.view === "compact"
      ? app.store.getRunSummary(params.runId)
      : app.store.getRunWorkspace(params.runId, { summary: query.view === "summary" });
  sendJson(response, 200, { ...workspace, taskUsage: app.store.getUsage({ taskId: workspace.run.taskId }) });
  return true;
}

/** Get console content. */
async function getConsoleContent({ app, response, params }) {
  const reference = app.store.getConsoleContentReference(params.runId, params.contentId);
  try {
    sendJson(response, 200, await app.runFiles.readConsoleContent(reference));
  } catch {
    sendJson(response, 409, { error: "执行内容不可读取或完整性校验失败；未恢复旧内容。" });
  }
  return true;
}

/** Get trace prompt. */
async function getTracePrompt({ app, response, params }) {
  const reference = app.store.getTracePromptReference(params.runId, params.traceId);
  try {
    sendJson(response, 200, await app.runFiles.readConsoleContent(reference));
  } catch {
    sendJson(response, 409, { error: "提示词快照不可读取或完整性校验失败；未恢复旧内容。" });
  }
  return true;
}

/** Get run console. */
function getRunConsole({ app, response, params, query }) {
  sendJson(
    response,
    200,
    app.store.getConsoleEvents(params.runId, {
      agentId: query.agentId,
      traceId: query.traceId,
      before: query.before,
      limit: query.limit ?? 200
    })
  );
  return true;
}

/** Confirm completion. */
function confirmCompletion({ app, response, params }) {
  sendJson(response, 200, { run: app.store.confirmRunCompletion(params.runId) });
  return true;
}

/** Stop run inquiries. */
function stopRunInquiries({ app, response, params }) {
  sendJson(response, 200, { run: stopInquiries(app.store, params.runId) });
  return true;
}

/** Submit run message. */
function submitRunMessage({ app, body, response, params }) {
  const { runExecutionOptions } = app;
  const runId = params.runId;
  const result = app.store.submitHumanMessage(runId, body, { initialize: true });
  if (!result.replayed)
    executeRun(app.store, runId, runExecutionOptions).catch((error) => console.error(`Run ${runId} dispatch failed: ${error.message}`));
  sendJson(response, 201, { ...result, replanRequested: false });
  return true;
}

/** Retry now. */
function retryNow({ app, response, params }) {
  const { runExecutionOptions } = app;
  const result = app.store.retryScheduledDispatches(params.runId);
  executeRun(app.store, result.run.id, runExecutionOptions).catch((error) => console.error(`Run ${result.run.id} dispatch failed: ${error.message}`));
  sendJson(response, 202, result);
  return true;
}

/** Retry orchestration. */
function retryOrchestration({ app, response, params }) {
  const { runExecutionOptions } = app;
  const run = app.store.retryFailedOrchestration(params.runId);
  executeRun(app.store, run.id, runExecutionOptions).catch((error) => console.error(`Run ${run.id} dispatch failed: ${error.message}`));
  sendJson(response, 202, { run });
  return true;
}

/** Retry failed node. */
function retryFailedNode({ app, body, response, params }) {
  const { runExecutionOptions } = app;
  const run = app.store.retryFailedNode(params.runId, body.workflowNodeId);
  executeRun(app.store, run.id, runExecutionOptions).catch((error) => console.error(`Run ${run.id} dispatch failed: ${error.message}`));
  sendJson(response, 202, { run });
  return true;
}

/** Pause. */
function pause({ app, body, response, params }) {
  sendJson(response, 200, { run: pauseRun(app.store, params.runId, body.reason || "用户暂停") });
  return true;
}

/** Resume. */
function resume({ app, response, params }) {
  const { runExecutionOptions } = app;
  const run = resumeRun(app.store, params.runId);
  app.store.addEvent({
    type: "run.manager_patrol_requested",
    runId: run.id,
    message: "用户继续 Run；项目经理立即基于当前状态重新评估。",
    data: { trigger: "manual_resume" }
  });
  executeRun(app.store, run.id, runExecutionOptions).catch((error) => console.error(`Run ${run.id} resume failed: ${error.message}`));
  sendJson(response, 202, { run });
  return true;
}

/** Terminate. */
function terminate({ app, body, response, params }) {
  sendJson(response, 200, { run: terminateRun(app.store, params.runId, body.reason || "用户终止") });
  return true;
}

export const runMembership = {
  routes: [{ method: "PUT", path: "/api/runs/:runId/members", contract: tasks.members, handler: updateRunMembers }]
};

export const runReads = {
  routes: [
    { method: "POST", path: "/api/runs/:runId/stop-execution", contract: tasks["stop-execution"], handler: ({app,body,params,response}) => {
      const result = app.store.stopTaskExecution(params.runId,body.traceId);
      if (result.stopped) {
        const key = body.traceId;
        terminateExecution(key + ":admission","手动终止");
        terminateExecution(key,"手动终止");
      }
      sendJson(response,200,result);
      return true;
    } },
    { method: "GET", path: "/api/runs/:runId/timeline", contract: tasks.timeline, handler: getTimeline },
    { method: "GET", path: "/api/runs/:runId/artifacts", contract: tasks.artifacts, handler: getArtifacts },
    { method: "GET", path: "/api/runs/:runId/collaboration", contract: tasks.collaboration, handler: getCollaboration },
    { method: "GET", path: "/api/runs/:runId/traces/:traceId", handler: getTrace },
    { method: "GET", path: "/api/runs/:runId/workspace", contract: tasks.progress, handler: getRunWorkspace },
    { method: "GET", path: "/api/runs/:runId/console-content/:contentId", contract: tasks["console-content"], handler: getConsoleContent },
    { method: "GET", path: "/api/runs/:runId/traces/:traceId/prompt", handler: getTracePrompt },
    { method: "GET", path: "/api/runs/:runId/console", contract: tasks.console, handler: getRunConsole }
  ]
};

export const runCommands = {
  routes: [
    { method: "POST", path: "/api/runs/:runId/confirm-completion", handler: confirmCompletion },
    { method: "POST", path: "/api/runs/:runId/stop-inquiries", handler: stopRunInquiries },
    { method: "POST", path: "/api/runs/:runId/messages", contract: tasks.message, handler: submitRunMessage },
    { method: "POST", path: "/api/runs/:runId/retry-now", contract: tasks["retry-now"], handler: retryNow },
    { method: "POST", path: "/api/runs/:runId/retry-orchestration", contract: tasks["retry-orchestration"], handler: retryOrchestration },
    { method: "POST", path: "/api/runs/:runId/retry-failed-node", contract: tasks["retry-failed-node"], handler: retryFailedNode },
    { method: "POST", path: "/api/runs/:runId/pause", contract: tasks.pause, handler: pause },
    { method: "POST", path: "/api/runs/:runId/resume", contract: tasks.resume, handler: resume },
    { method: "POST", path: "/api/runs/:runId/terminate", contract: tasks.terminate, handler: terminate }
  ]
};
