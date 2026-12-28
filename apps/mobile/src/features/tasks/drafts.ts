import type { TaskCreateInput, TaskStartInput, TaskUpdateInput } from '../../api/contracts.generated';
import type { ApiClient } from '../../api/client';
import type { TaskSummary } from './model';

export const editable = (task: Pick<TaskSummary, 'kind' | 'status' | 'archivedAt' | 'runs'>) =>
  task.kind === 'manual' && task.status === 'backlog' && !task.archivedAt && !task.runs?.length;

// The task directory excludes automations and omits kind. EditDraft rechecks the full task.
export function taskListPath(task: Pick<TaskSummary, 'kind' | 'status' | 'archivedAt' | 'runs'>) {
  return editable({ ...task, kind: task.kind ?? 'manual' }) ? '/task/compose' : '/task/[taskId]';
}

export function memberSelectionIssue(members: string[], manager: string | null, unavailable: string[]) {
  if (!members.length) return 'empty';
  if (unavailable.length) return 'unavailable';
  if (!manager || !members.includes(manager)) return 'manager';
  return null;
}

type SavedTask = { task: { id: string } };

export function saveDraft(client: Pick<ApiClient, 'post' | 'put'>, input: TaskCreateInput & TaskUpdateInput, id?: string) {
  return id
    ? client.put<SavedTask>(`/api/tasks/${encodeURIComponent(id)}`, input)
    : client.post<SavedTask>('/api/tasks', input);
}

/** A lost response may hide a committed Run. Read it back without replaying POST. */
export async function startDraft(client: Pick<ApiClient, 'post' | 'get'>, taskId: string) {
  const path = `/api/tasks/${encodeURIComponent(taskId)}`;
  try {
    const { run } = await client.post<{ run: { id: string } }>(`${path}/run`, {} satisfies TaskStartInput);
    return run.id;
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (status && status >= 400 && status < 500 && status !== 408) throw error;
    const result = await client.get<{ task: TaskSummary }>(path).catch(() => null);
    if (!result) return { unconfirmed: (error as Error).message };
    const run = result.task.runs?.[0];
    if (!run) throw error;
    return run.id;
  }
}
