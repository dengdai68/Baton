// The task title and status share the native toolbar.
import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { CircleCheck, FolderOpen, SlidersHorizontal, Pencil, Play, RotateCcw } from 'lucide-react-native';
import { useLayoutEffect, useRef, useState } from 'react';
import { Platform, ScrollView, useWindowDimensions, View } from 'react-native';

import { autoRetryLabel, earliestAutoRetry, workflowDisplay } from '@shared/console-projections.mjs';
import type { TaskResumeInput, TaskRetryFailedNodeInput, TaskRetryNowInput, TaskRetryOrchestrationInput } from '@/api/contracts.generated';
import { useWorkspaceKey } from '@/api/queries';
import { startTask } from '@/features/tasks/actions';
import { editable } from '@/features/tasks/drafts';
import { TaskControls } from '@/features/workspace/details';
import { Collaboration, openConsole } from '@/features/workspace/collaboration';
import { acceptanceReview, failedRunRecovery, retryableDispatches, useCollaboration, useRunWorkspace, useTaskDetail, type Workspace } from '@/features/workspace/data';
import { $t, $tm, useLocale } from '@/i18n';
import { taskCardStyle, useTheme } from '@/theme';
import { Button } from '@/ui/button';
import { ComposerLayout } from '@/ui/composer';
import { HeaderButtons, headerRightOptions, leadingTitleOptions, useContentTopInset } from '@/ui/header';
import { IconButton } from '@/ui/icon-button';
import { Markdown } from '@/ui/markdown';
import { ErrorState, LoadingState } from '@/ui/states';
import { STATUS_PILL_HEIGHT, StatusPill } from '@/ui/status';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';

const statusRow = { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32 } as const;

function failureText(workspace: Workspace): string {
  const failure = workspace.run.failure;
  if (failure?.message) {
    const active = (workspace.traces || []).filter((trace) => trace.status === 'running').length;
    return $tm(failure.message) + (active ? $t('\n另有 {0} 名员工正在收尾，结束后可重试。', [active]) : '');
  }
  return failedRunRecovery(workspace)?.type === 'node' ? $t('已有失败的业务调用；请选择需要由原员工继续的职责。') : $t('本轮没有完成；请查看保留的调用记录 与协作记录。');
}

const statusAction = {
  size: 'sm' as const,
  hitSlop: 10,
  style: { minHeight: STATUS_PILL_HEIGHT, alignSelf: 'center' as const },
};

export default function TaskWorkspace() {
  useLocale();
  const { taskId, runId: runParam } = useLocalSearchParams<{ taskId: string; runId?: string }>();
  const { colors, scheme } = useTheme();
  const client = useClient();
  const toast = useToast();
  const scope = useWorkspaceKey();
  const queryClient = useQueryClient();
  const topInset = useContentTopInset();
  const starting = useRef(false);
  const [busy, setBusy] = useState<string | null>(null);
  const task = useTaskDetail(taskId);
  const runId = runParam || task.data?.runs?.[0]?.id;
  const workspace = useRunWorkspace(runId);
  const collaboration = useCollaboration(runId);
  const data = workspace.data;
  const run = data?.run;
  const [retryError, setRetryError] = useState<{ key: string; message: string }>();
  const retryKey = JSON.stringify([run?.id, run?.status, run?.failure?.message, run?.failure?.dispatchId]);

  const errorScroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  // Each failed attempt gets a new result, even if the server repeats the same text.
  useLayoutEffect(() => {
    if (retryError?.key === retryKey) errorScroll.current?.scrollTo({ y: 0, animated: false });
  }, [retryError, retryKey]);

  async function act(label: string, work: () => Promise<unknown>) {
    if (label === 'start') {
      if (starting.current) return;
      starting.current = true;
    }
    setRetryError(undefined);
    setBusy(label);
    try {
      await work();
      await queryClient.invalidateQueries({ queryKey: scope });
    } catch (error) {
      if (label.startsWith('retry-')) setRetryError({ key: retryKey, message: (error as Error).message });
      else toast((error as Error).message, true);
    } finally {
      if (label === 'start') starting.current = false;
      setBusy(null);
    }
  }

  const current = task.data;
  const { width } = useWindowDimensions();
  const automationAcceptance = run?.task.kind === 'automation' && run.status === 'awaiting_acceptance';
  const title = current?.title || $t('任务');
  const screen = (
    <Stack.Screen
      options={{
        title,
        ...leadingTitleOptions(
          <View pointerEvents="none" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: Math.max(120, width - (Platform.OS === 'ios' ? 156 : 136)) }}>
            <Txt variant="titleSm" weight="semibold" numberOfLines={1} ellipsizeMode="tail" style={{ flexShrink: 1 }}>{title}</Txt>
            {current && <StatusPill centered compact status={automationAcceptance ? undefined : run?.status ?? current.status}
              label={automationAcceptance ? $t('待验收') : undefined} tone={automationAcceptance ? 'attention' : undefined} />}
            {run && workspace.live ? <View accessibilityLabel={$t('实时同步')} style={{ width: 5, height: 5, borderRadius: 4, backgroundColor: colors.live }} /> : null}
          </View>
        ),
        ...headerRightOptions(
          <HeaderButtons>
            {runId ? <IconButton size={32} iconSize={17} icon={FolderOpen} label={$t('文件')} onPress={() => router.push({ pathname: '/task/files', params: { taskId, runId } })} /> : null}
            {runId ? <IconButton size={32} iconSize={17} icon={SlidersHorizontal} label={$t('任务详情')} onPress={() => router.push({ pathname: '/task/details', params: { taskId, runId } })} /> : null}
          </HeaderButtons>
        ),
      }}
    />
  );

  if (task.isPending || (runId && workspace.isPending)) return (
    <View style={{ flex: 1, paddingTop: topInset, backgroundColor: colors.bgCanvas }}>
      {screen}
      <LoadingState rows={5} label={$t('正在读取协作记录与当前状态')} />
    </View>
  );
  if (!current) return <>{screen}<ErrorState title={$t('任务加载失败')} message={task.error?.message || ''} onRetry={() => void task.refetch()} /></>;

  if (!runId) {
    // A draft: its brief, then start or edit.
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ padding: 16, paddingTop: 0, gap: 10 }}>
        {screen}
        <View style={statusRow}>
          <View style={{ flex: 1 }} />
          {editable(current) ? <IconButton size={STATUS_PILL_HEIGHT} icon={Pencil} label={$t('编辑')} onPress={() => router.push({ pathname: '/task/compose', params: { taskId: current.id } })} /> : null}
          {editable(current) ? <IconButton size={STATUS_PILL_HEIGHT} icon={Play} label={$t('启动')} tinted loading={busy === 'start'} onPress={() => void act('start', () => startTask(client, current.id, toast))} /> : null}
        </View>
        <Markdown content={current.objective || ''} />
        <TaskControls taskId={taskId} />
      </ScrollView>
    );
  }
  if (!data || !run) return <>{screen}<ErrorState title={$t('任务加载失败')} message={workspace.error?.message || ''} onRetry={() => void workspace.refetch()} /></>;

  const acceptance = acceptanceReview(data);
  const retries = retryableDispatches(data);
  const recovery = failedRunRecovery(data);
  const runningTraces = (data.traces || []).some((trace) => trace.status === 'running');
  const nodes = (workflowDisplay(run.task.workflowSnapshot)?.nodes || []) as Array<{ id: string; title?: string }>;
  const actionHint = acceptance ? $t('任务已完成，请确认完成。') : autoRetryLabel(earliestAutoRetry(retries));

  // Keep one primary action within reach above the composer.
  const next = acceptance ? (
    <Button {...statusAction} variant="primary" icon={CircleCheck} label={$t('确认完成')} onPress={() => router.push({ pathname: '/task/confirm', params: { taskId, runId: run.id } })} />
  ) : run.status === 'paused' ? (
    <Button {...statusAction} variant="primary" icon={Play} label={$t('继续')} loading={busy === 'resume'} onPress={() => void act('resume', async () => {
      await client.post(`/api/runs/${run.id}/resume`, {} satisfies TaskResumeInput);
      toast($t('Run 已继续；项目经理正在依据当前状态重新评估。'));
    })} />
  ) : retries.length ? (
    <Button {...statusAction} variant="attention" icon={RotateCcw} label={$t('立即重试')} loading={busy === 'retry-now'}
      onPress={() => void act('retry-now', async () => {
        const result = await client.post<{ dispatchIds: string[] }>(`/api/runs/${run.id}/retry-now`, {} satisfies TaskRetryNowInput);
        toast($t('已请求立即重试 {0} 项调用；失败 Trace 已保留。', [result.dispatchIds.length]));
      })} />
  ) : recovery?.type === 'orchestration' ? (
    <Button {...statusAction} variant="attention" icon={RotateCcw} label={$t('重新尝试')} disabled={runningTraces} loading={busy === 'retry-orchestration'}
      onPress={() => void act('retry-orchestration', async () => {
        await client.post(`/api/runs/${run.id}/retry-orchestration`, {} satisfies TaskRetryOrchestrationInput);
        toast($t('已请求重新准备运行环境并继续原投递。'));
      })} />
  ) : null;

  const errorMessage = retryError?.key === retryKey ? retryError.message : undefined;
  const failure = run.status === 'failed' ? failureText(data) : null;
  const actions = next || recovery?.type === 'node' || failure ? (
    <View style={{ ...taskCardStyle(scheme), marginHorizontal: 12, paddingHorizontal: 10, paddingVertical: 5, gap: 4 }}>
      {(failure || errorMessage) && (
        <ScrollView ref={errorScroll} style={{ maxHeight: 84, flexGrow: 0 }} keyboardShouldPersistTaps="handled">
          {errorMessage && <Txt accessibilityRole="alert" selectable variant="small" color={colors.stFailed} style={{ paddingVertical: 3 }}>{errorMessage}</Txt>}
          {failure && failure !== errorMessage && <Txt accessibilityRole="alert" selectable variant="small" style={{ paddingVertical: 3 }}>{failure}</Txt>}
        </ScrollView>
      )}
      {next && <View style={statusRow}>
        <View style={{ flex: 1 }}>{actionHint ? <Txt variant="small" tone="secondary">{actionHint}</Txt> : null}</View>
        {next}
      </View>}
      {recovery?.type === 'node' ? (
        <ScrollView horizontal keyboardShouldPersistTaps="handled" contentContainerStyle={{ alignItems: 'center', gap: 8, minHeight: 36 }}>
          {recovery.nodeIds.map((nodeId) => (
            <Button key={nodeId} {...statusAction} variant="attention" icon={RotateCcw} disabled={runningTraces} loading={busy === 'retry-node:' + nodeId}
              label={$t('从「{0}」恢复', [nodes.find((node) => node.id === nodeId)?.title || nodeId])}
              onPress={() => void act('retry-node:' + nodeId, async () => {
                await client.post(`/api/runs/${run.id}/retry-failed-node`, { workflowNodeId: nodeId } satisfies TaskRetryFailedNodeInput);
                toast($t('已请求原员工继续失败投递；原会话与历史证据已保留。'));
              })} />
          ))}
        </ScrollView>
      ) : null}
    </View>
  ) : null;

  return (
    <ComposerLayout style={{ flex: 1, backgroundColor: colors.bgCanvas, paddingTop: topInset }}>
      {screen}
      <View style={{ flex: 1 }}>
        <Collaboration key={run.id} actions={actions} collaboration={collaboration} workspace={data} onOpenConsole={(agentId, traceId) => openConsole(taskId, run.id, agentId, traceId)} onSent={() => void workspace.refetch()} />
      </View>
    </ComposerLayout>
  );
}
