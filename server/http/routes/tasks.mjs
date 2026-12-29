// Task creation, editing, archiving, deletion and Run startup.
import { tasks } from "../../../client/contracts/tasks.mjs";
import { executeRun } from "../../orchestrator.mjs";
import { sendJson } from "../json.mjs";

/** Run the deletion interlock for every subsequent write, including unknown paths. */
export function checkTaskDeletion({ app, request, pathname }) {
  const { taskDeletionLocks } = app;
  if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && taskDeletionLocks.size) {
    const runId = pathname.match(/^\/api\/runs\/([^/]+)/)?.[1],
      taskId = pathname.match(/^\/api\/tasks\/([^/]+)/)?.[1];
    if (taskDeletionLocks.has(taskId) || (runId && app.store.hasRun(runId) && taskDeletionLocks.has(app.store.getRun(runId).taskId))) {
      throw new Error("任务正在删除，请稍候");
    }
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
function createTask({ app, body, response }) {
  const task = app.store.createTask(body);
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
async function updateTask({ app, body, response, params }) {
  const previous = body.attachmentIds ? app.store.getTask(params.taskId).attachments || [] : [];
  const task = app.store.updateTask(params.taskId, body);
  for (const file of previous) {
    if (!body.attachmentIds.includes(file.id)) await app.runFiles.discardTaskAttachment(file).catch(() =>
      console.error('Detached task input could not be removed.'));
  }
  sendJson(response, 200, { task });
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
      for (const file of deleted.task?.attachments || []) await app.runFiles.discardTaskAttachment(file);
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
    { method: "GET", path: "/api/tasks", contract: tasks.list, handler: listTasks },
    { method: "GET", path: "/api/projects", contract: tasks.projects, handler({ app, response }) {
      sendJson(response, 200, app.store.listProjects()); return true;
    } },
    { method: "POST", path: "/api/projects", contract: tasks["create-project"], handler({ app, body, response }) {
      sendJson(response, 201, { project: app.store.createProject(body) }); return true;
    } },
    { method: "PUT", path: "/api/projects/:id", contract: tasks["update-project"], handler({ app, body, params, response }) {
      sendJson(response, 200, { project: app.store.updateProject(params.id, body) }); return true;
    } },
    { method: "POST", path: "/api/project-tasks", contract: tasks.move, handler({ app, body, response }) {
      if (body.taskIds.some(id => app.taskDeletionLocks.has(id))) throw new Error("任务正在删除，请稍候");
      sendJson(response, 200, { changes: app.store.moveTasks(body) }); return true;
    } },
    { method: "POST", path: "/api/tasks", contract: tasks.create, handler: createTask },
    { method: "POST", path: "/api/tasks/:taskId/pin", defaults: { pinned: true }, contract: tasks.pin, handler: setTaskPin },
    { method: "POST", path: "/api/tasks/:taskId/unpin", defaults: { pinned: false }, contract: tasks.unpin, handler: setTaskPin },
    { method: "POST", path: "/api/tasks/:taskId/archive", contract: tasks.archive, handler: archiveTask },
    { method: "POST", path: "/api/tasks/:taskId/unarchive", contract: tasks.unarchive, handler: unarchiveTask },
    { method: "PUT", path: "/api/tasks/:taskId", contract: tasks.update, handler: updateTask },
    { method: "DELETE", path: "/api/tasks/:taskId", contract: tasks.delete, handler: deleteTask }
  ]
};

export const taskStarts = {
  routes: [{ method: "POST", path: "/api/tasks/:taskId/run", contract: tasks.start, handler: startTaskRun }]
};
