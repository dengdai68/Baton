// Run membership, workspace queries, collaboration and execution commands.
import { collaborationRecords } from "../../../client/console-projections.mjs";
import { executeRun, pauseRun, resumeRun, terminateRun, stopInquiries } from "../../orchestrator.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Update run members. */
async function updateRunMembers({ app, request, response, params }) {
  sendJson(response, 200, app.store.updateRunMembers(params.runId, await readJson(request)));
  return true;
}

/** Get timeline. */
function getTimeline({ app, response, params, searchParams }) {
  const runtime = searchParams.get("runtime");
  if (runtime !== null && !["0", "1"].includes(runtime)) throw new Error("runtime 必须为 0 或 1");
  sendJson(
    response,
    200,
    app.store.getRunTimeline(params.runId, {
      before: searchParams.get("before"),
      at: searchParams.get("at"),
      kind: searchParams.get("kind"),
      limit: Number(searchParams.get("limit") ?? 30),
      runtime: runtime === "1"
    })
  );
  return true;
}

/** Get artifacts. */
function getArtifacts({ app, response, params, searchParams }) {
  sendJson(
    response,
    200,
    app.store.getRunArtifacts(params.runId, { before: searchParams.get("before"), limit: Number(searchParams.get("limit") || 20) })
  );
  return true;
}

/** Get collaboration. */
function getCollaboration({ app, response, params, searchParams }) {
  const { workspace, selected, ...pagination } = app.store.getRunCollaboration(params.runId, {
    before: searchParams.get("before"),
    limit: Number(searchParams.get("limit") || 30),
    human: searchParams.get("human") === "true"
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
function getRunWorkspace({ app, response, params, searchParams }) {
  const workspace =
    searchParams.get("view") === "compact"
      ? app.store.getRunSummary(params.runId)
      : app.store.getRunWorkspace(params.runId, { summary: searchParams.get("view") === "summary" });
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
function getRunConsole({ app, response, params, searchParams }) {
  sendJson(
    response,
    200,
    app.store.getConsoleEvents(params.runId, {
      agentId: searchParams.get("agentId"),
      traceId: searchParams.get("traceId"),
      before: searchParams.get("before"),
      limit: Number(searchParams.get("limit") || 200)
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
async function submitRunMessage({ app, request, response, params }) {
  const { runExecutionOptions } = app;
  const runId = params.runId;
  const input = await readJson(request);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !["content", "recipientAgentId", "replyToMessageId", "attachmentIds", "clientRequestId"].includes(key))
  )
    throw new Error("协作消息字段无效");
  const result = app.store.submitHumanMessage(runId, input, { initialize: true });
  if (!result.replayed)
    executeRun(app.store, runId, runExecutionOptions).catch((error) => console.error(`Run ${runId} dispatch failed: ${error.message}`));
  sendJson(response, 201, { ...result, replanRequested: false });
  return true;
}

/** Retry now. */
async function retryNow({ app, request, response, params }) {
  const { runExecutionOptions } = app;
  await readJson(request);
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
async function retryFailedNode({ app, request, response, params }) {
  const { runExecutionOptions } = app;
  const run = app.store.retryFailedNode(params.runId, (await readJson(request)).workflowNodeId);
  executeRun(app.store, run.id, runExecutionOptions).catch((error) => console.error(`Run ${run.id} dispatch failed: ${error.message}`));
  sendJson(response, 202, { run });
  return true;
}

/** Pause. */
async function pause({ app, request, response, params }) {
  const input = await readJson(request);
  sendJson(response, 200, { run: pauseRun(app.store, params.runId, input.reason || "用户暂停") });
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
async function terminate({ app, request, response, params }) {
  const input = await readJson(request);
  sendJson(response, 200, { run: terminateRun(app.store, params.runId, input.reason || "用户终止") });
  return true;
}

export const runMembership = {
  routes: [{ method: "PUT", path: "/api/runs/:runId/members", handler: updateRunMembers }]
};

export const runReads = {
  routes: [
    { method: "GET", path: "/api/runs/:runId/timeline", handler: getTimeline },
    { method: "GET", path: "/api/runs/:runId/artifacts", handler: getArtifacts },
    { method: "GET", path: "/api/runs/:runId/collaboration", handler: getCollaboration },
    { method: "GET", path: "/api/runs/:runId/traces/:traceId", handler: getTrace },
    { method: "GET", path: "/api/runs/:runId/workspace", handler: getRunWorkspace },
    { method: "GET", path: "/api/runs/:runId/console-content/:contentId", handler: getConsoleContent },
    { method: "GET", path: "/api/runs/:runId/traces/:traceId/prompt", handler: getTracePrompt },
    { method: "GET", path: "/api/runs/:runId/console", handler: getRunConsole }
  ]
};

export const runCommands = {
  routes: [
    { method: "POST", path: "/api/runs/:runId/confirm-completion", handler: confirmCompletion },
    { method: "POST", path: "/api/runs/:runId/stop-inquiries", handler: stopRunInquiries },
    { method: "POST", path: "/api/runs/:runId/messages", handler: submitRunMessage },
    { method: "POST", path: "/api/runs/:runId/retry-now", handler: retryNow },
    { method: "POST", path: "/api/runs/:runId/retry-orchestration", handler: retryOrchestration },
    { method: "POST", path: "/api/runs/:runId/retry-failed-node", handler: retryFailedNode },
    { method: "POST", path: "/api/runs/:runId/pause", handler: pause },
    { method: "POST", path: "/api/runs/:runId/resume", handler: resume },
    { method: "POST", path: "/api/runs/:runId/terminate", handler: terminate }
  ]
};
