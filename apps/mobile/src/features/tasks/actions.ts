// Task commands shared by the list, the workspace and the inbox.
import { router } from 'expo-router';
import { Alert } from 'react-native';

import type { TaskArchiveInput, TaskPinInput, TaskUnarchiveInput, TaskUnpinInput } from '@/api/contracts.generated';
import type { ApiClient } from '@/api/client';
import { $t } from '@/i18n';
import { startDraft } from './drafts';
import type { TaskSummary } from './model';

type Toast = (message: string, error?: boolean) => void;

/** Start a draft's Run and open its workspace. */
export async function startTask(client: ApiClient, taskId: string, toast: Toast) {
  const runId = await startDraft(client, taskId);
  if (typeof runId !== 'string') {
    toast($t('{0}，但启动响应未确认：{1}。无法重新读取任务中心，请恢复连接后刷新再确认。', [$t('已保存'), runId.unconfirmed]), true);
    return;
  }
  toast($t('真实本机 Run 已启动'));
  router.push({ pathname: '/task/[taskId]', params: { taskId, runId } });
}

export async function archiveTask(client: ApiClient, taskId: string, toast: Toast, restore = false) {
  await client.post(`/api/tasks/${taskId}/${restore ? 'unarchive' : 'archive'}`, {} satisfies TaskArchiveInput & TaskUnarchiveInput);
  toast(restore ? $t('任务已恢复到任务中心') : $t('任务已归档'));
}

/** Pin or unpin a task-center task (Mac: web/app/tasks.mjs data-task-pin; server: POST /api/tasks/:id/pin|unpin). */
export async function setTaskPinned(client: ApiClient, taskId: string, pinned: boolean) {
  await client.post(`/api/tasks/${taskId}/${pinned ? 'pin' : 'unpin'}`, {} satisfies TaskPinInput & TaskUnpinInput);
}

/** Explicit destructive confirmation mirroring the Mac dialog's consequences. */
export function confirmDeleteTask(task: TaskSummary, onConfirm: () => void) {
  if (task.deletionBlockedBy) {
    Alert.alert($t('暂时不能删除'), task.deletionBlockedBy === 'active_inquiries' ? $t('答疑进行中，请等待答复完成后重试删除。') : $t('存在活跃 Run，不能删除 Task。'));
    return;
  }
  Alert.alert(
    $t('删除任务'),
    $t('将永久删除「{0}」及其 Run、消息、交付快照和审计记录，无法恢复。活跃 Run 或答疑进行中时不能删除。', [task.title]),
    [
      { text: $t('取消'), style: 'cancel' },
      { text: $t('永久删除任务'), style: 'destructive', onPress: onConfirm },
    ],
  );
}

export async function deleteTask(client: ApiClient, taskId: string, toast: Toast) {
  const result = await client.del<{ runFileCleanup?: string }>(`/api/tasks/${taskId}`);
  toast(result?.runFileCleanup === 'pending' ? $t('任务记录已删除；本地快照已隔离，服务将在下次启动时继续清理。') : $t('任务及其本地运行记录已删除。'));
}
