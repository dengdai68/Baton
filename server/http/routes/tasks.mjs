// Task creation, editing, archiving, deletion and Run startup.
import { executeRun } from "../../orchestrator.mjs";
import { readJson, sendJson } from "../json.mjs";

/** Run the deletion interlock for every subsequent write, including unknown paths. */
export function checkTaskDeletion({ app, request, pathname }) {
  const { taskDeletionLocks } = app;
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
    const runId = pathname.match(/^\/api\/runs\/([^/]+)/)?.[1],
      taskId = pathname.match(/^\/api\/tasks\/([^/]+)/)?.[1];
    if (taskDeletionLocks.has(taskId) || (runId && taskDeletionLocks.has(app.store.getRun(runId)?.taskId))) throw new Error("任务正在删除，请稍候");
  }
}

// Export the lock helper so tests can hold the first deletion open while attempting a second.
/** Exclude concurrent deletes until the staged file operation settles. */
export async function withTaskDeletionLock(locks, taskId, work) {
  if (locks.has(taskId)) throw new Error("Task 正在删除，请稍候");
  locks.add(taskId);
  try {
    return await work();
  } finally {
    locks.delete(taskId);
  }
}

/** List tasks. */
function listTasks({ app, response }) {
  sendJson(response, 200, { tasks: app.store.listTasks() });
  return true;
}

/** Create task. */
async function createTask({ app, request, response }) {
  const task = app.store.createTask(await readJson(request));
  // Directory preparation is retriable during Run startup; task creation is metadata-only.
  sendJson(response, 201, { task });
  return true;
}

/** Set task pin. */
function setTaskPin({ app, response, params }) {
  sendJson(response, 200, { task: app.store.setTaskPinned(params.taskId, params.pinned) });
  return true;
}

/** Archive task. */
function archiveTask({ app, response, params }) {
  sendJson(response, 200, { task: app.store.archiveTask(params.taskId) });
  return true;
}

/** Unarchive task. */
function unarchiveTask({ app, response, params }) {
  sendJson(response, 200, { task: app.store.unarchiveTask(params.taskId) });
  return true;
}

/** Update task. */
async function updateTask({ app, request, response, params }) {
  sendJson(response, 200, { task: app.store.updateTask(params.taskId, await readJson(request)) });
  return true;
}

/** Delete task. */
async function deleteTask({ app, response, params }) {
  const { taskDeletionLocks } = app;
  const taskId = params.taskId;
  return withTaskDeletionLock(taskDeletionLocks, taskId, async () => {
    app.store.assertTaskDeletionAllowed(taskId);
    const relatedRuns = app.store.taskRunIds(taskId).map((id) => ({ id }));
    const staged = await app.runFiles.stageRunsForDeletion(relatedRuns.map((run) => run.id));
    let deleted;
    try {
      deleted = app.store.deleteTask(taskId);
    } catch (error) {
      if (staged) {
        try {
          await app.runFiles.restoreStagedRuns(staged);
        } catch {
          console.error("Task deletion was rejected; retained Run files await safe recovery.");
        }
      }
      throw error;
    }
    try {
      if (staged) await app.runFiles.finalizeStagedRuns(staged);
    } catch {
      console.error("Task metadata was deleted; isolated Run files await cleanup recovery.");
      sendJson(response, 202, { ...deleted, runFileCleanup: "pending" });
      return true;
    }
    sendJson(response, 200, deleted);
    return true;
  });
}

/** Start task run. */
function startTaskRun({ app, response, params }) {
  const { runExecutionOptions } = app;
  const run = app.store.createRun(params.taskId);
  executeRun(app.store, run.id, runExecutionOptions).catch((error) => console.error(`Run ${run.id} dispatch failed: ${error.message}`));
  sendJson(response, 202, { run });
  return true;
}

export const taskRoutes = {
  routes: [
    { method: "GET", path: "/api/tasks", handler: listTasks },
    { method: "POST", path: "/api/tasks", handler: createTask },
    { method: "POST", path: "/api/tasks/:taskId/pin", defaults: { pinned: true }, handler: setTaskPin },
    { method: "POST", path: "/api/tasks/:taskId/unpin", defaults: { pinned: false }, handler: setTaskPin },
    { method: "POST", path: "/api/tasks/:taskId/archive", handler: archiveTask },
    { method: "POST", path: "/api/tasks/:taskId/unarchive", handler: unarchiveTask },
    { method: "PUT", path: "/api/tasks/:taskId", handler: updateTask },
    { method: "DELETE", path: "/api/tasks/:taskId", handler: deleteTask }
  ]
};

export const taskStarts = {
  routes: [{ method: "POST", path: "/api/tasks/:taskId/run", handler: startTaskRun }]
};
