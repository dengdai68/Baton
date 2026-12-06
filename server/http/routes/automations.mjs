// Automation schedules, triggers and staged deletion of triggered tasks.
import { automations } from "../../../client/contracts/automations.mjs";
import { previewSchedule } from "../../automation-schedule.mjs";
import { diagnostic } from "../../diagnostics.mjs";
import { executeRun, isRunExecuting, terminateRun } from "../../orchestrator.mjs";
import { hasActiveExecution } from "../../runtime/registry.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Preview automation. */
async function previewAutomation({ request, response }) {
  const input = await readJson(request);
  if (Object.keys(input).some((key) => key !== "cron")) throw new Error("只接受 cron，自动使用本机时区");
  sendJson(response, 200, { times: previewSchedule(input.cron) });
  return true;
}

/** List automations. */
function listAutomations({ app, response, query }) {
  sendJson(response, 200, app.store.listAutomations(query));
  return true;
}

/** Create automation. */
function createAutomation({ app, body, response }) {
  sendJson(response, 201, { automation: app.store.saveAutomation(body) });
  return true;
}

/** Check the lock on item and trigger paths, including unsupported write methods. */
function checkAutomationDeletion({ app, request, pathname }) {
  const { automationDeletionLocks } = app;
  const automationMatch = pathname.match(/^\/api\/automations\/([^/]+)(?:\/(triggers|trigger))?$/);
  if (automationMatch) {
    const automationId = automationMatch[1];
    if (automationDeletionLocks.has(automationId) && request.method !== "GET") throw new Error("自动化正在删除，请稍候");
  }
}

/** Get automation triggers. */
function getAutomationTriggers({ app, response, params, query }) {
  const { automationId } = params;
  sendJson(response, 200, app.store.listAutomationTriggers(automationId, query));
  return true;
}

/** Trigger automation. */
function triggerAutomation({ app, response, params }) {
  const { runExecutionOptions } = app;
  const { automationId } = params;
  const record = app.store.triggerAutomation(automationId);
  if (record.runId && record.outcome === "started")
    void executeRun(app.store, record.runId, runExecutionOptions).catch((error) =>
      diagnostic("automation.execute_failed", { error, runId: record.runId })
    );
  sendJson(response, 201, { trigger: record });
  return true;
}

/** Get automation. */
function getAutomation({ app, response, params }) {
  const { automationId } = params;
  sendJson(response, 200, { automation: app.store.getAutomation(automationId) });
  return true;
}

/** Update automation. */
function updateAutomation({ app, body, response, params }) {
  const { automationId } = params;
  sendJson(response, 200, { automation: app.store.saveAutomation(body, automationId) });
  return true;
}

/** Delete automation. */
async function deleteAutomation({ app, response, params }) {
  const { taskDeletionLocks, automationDeletionLocks } = app;
  const { automationId } = params;
  const plan = app.store.automationDeletionPlan(automationId);
  if (plan.taskIds.some((id) => taskDeletionLocks.has(id))) throw new Error("任务正在删除，请稍候");
  automationDeletionLocks.add(automationId);
  plan.taskIds.forEach((id) => taskDeletionLocks.add(id));
  let staged, deleted;
  try {
    for (const runId of plan.runIds) terminateRun(app.store, runId, "删除已停用自动化");
    const deadline = Date.now() + 15000;
    while (plan.runIds.some((id) => isRunExecuting(app.store, id) || hasActiveExecution(id))) {
      if (Date.now() > deadline) throw new Error("任务仍在退出，请稍后重试删除；记录尚未删除");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    staged = await app.runFiles.stageRunsForDeletion(plan.runIds);
    try {
      deleted = app.store.deleteAutomation(automationId);
    } catch (error) {
      if (staged) await app.runFiles.restoreStagedRuns(staged);
      throw error;
    }
    try {
      if (staged) await app.runFiles.finalizeStagedRuns(staged);
    } catch {
      sendJson(response, 202, { ...deleted, runFileCleanup: "pending" });
      return true;
    }
    sendJson(response, 200, deleted);
    return true;
  } finally {
    automationDeletionLocks.delete(automationId);
    plan.taskIds.forEach((id) => taskDeletionLocks.delete(id));
  }
}

export const automationCollection = {
  routes: [
    { method: "POST", path: "/api/automations/preview", handler: previewAutomation },
    { method: "GET", path: "/api/automations", contract: automations.list, handler: listAutomations },
    { method: "POST", path: "/api/automations", contract: automations.create, handler: createAutomation }
  ]
};

export const automationItems = {
  before: checkAutomationDeletion,
  routes: [
    { method: "GET", path: "/api/automations/:automationId/triggers", contract: automations.triggers, handler: getAutomationTriggers },
    { method: "POST", path: "/api/automations/:automationId/trigger", contract: automations.trigger, handler: triggerAutomation },
    { method: "GET", path: "/api/automations/:automationId", contract: automations.get, handler: getAutomation },
    { method: "PUT", path: "/api/automations/:automationId", contract: automations.update, handler: updateAutomation },
    { method: "DELETE", path: "/api/automations/:automationId", contract: automations.delete, handler: deleteAutomation }
  ]
};
