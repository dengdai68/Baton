import type { TaskSummary } from './model';

type Control = 'pause' | 'resume' | 'archive' | 'restore' | 'delete' | 'terminate';

// Keep the destructive Run command last, separate from the primary composer action.
export function taskControls(task: Pick<TaskSummary, 'status' | 'archivedAt' | 'deletionBlockedBy'>, runStatus?: string) {
  const active = ['planning', 'running', 'awaiting_human', 'review'].includes(runStatus ?? '');
  const controls: Control[] = [];
  if (active) controls.push('pause');
  if (runStatus === 'paused') controls.push('resume');
  if (task.status === 'done' && !task.archivedAt) controls.push('archive');
  if (task.archivedAt) controls.push('restore');
  if (task.deletionBlockedBy === null) controls.push('delete');
  if (active || ['paused', 'awaiting_acceptance', 'failed'].includes(runStatus ?? '')) controls.push('terminate');
  return controls;
}
