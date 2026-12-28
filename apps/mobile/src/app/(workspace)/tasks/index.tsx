import { Txt } from '@/ui/text';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, Stack } from 'expo-router';
import { ArrowDownFromLine, ArrowUpToLine, FolderInput, ListChecks, Plus, X } from 'lucide-react-native';
import { useMemo, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';

import { usePageQuery, useManualRefresh, useWorkspaceKey } from '@/api/queries';
import { archiveTask, setTaskPinned } from '@/features/tasks/actions';
import { taskListPath } from '@/features/tasks/drafts';
import { byNeed, type Chip, chipOptions, readTaskDirectory, rowAction, statusFilters, type TaskSummary, taskMatchesChip } from '@/features/tasks/model';
import { ProjectPicker, useProjects } from '@/features/tasks/project-picker';
import { ALL, moveInput, pinSelection, projectMatches } from '@/features/tasks/projects';
import { TaskRow } from '@/features/tasks/task-row';
import { $t, useLocale } from '@/i18n';
import { useDebounced } from '@/lib/store';
import { useTheme } from '@/theme';
import { HeaderButton, HeaderButtons, headerRightOptions } from '@/ui/header';
import ArchivedTasks from './archive';
import { IconButton } from '@/ui/icon-button';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { StatusFilter, TabToolbar } from '@/ui/toolbar';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';

export default function Tasks() {
  useLocale();
  const client = useClient();
  const toast = useToast();
  const scope = useWorkspaceKey();
  const { colors } = useTheme();
  const cache = useQueryClient();
  const projects = useProjects();
  const projectById = useMemo(() => new Map(projects.data?.projects.map(p => [p.id, p])), [projects.data]);
  const [project, setProject] = useState(ALL);
  const [selection, setSelection] = useState<string[] | null>(null);
  const [pinning, setPinning] = useState(false);
  const [moving, setMoving] = useState(false);
  const activeProject = projects.data?.projects.find(p => p.id === project && !p.archivedAt);

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [busy, setBusy] = useState<string | null>(null);
  const term = useDebounced(search.trim(), 300);
  const directory = useQuery({
    queryKey: [...scope, 'tasks', term],
    queryFn: () => readTaskDirectory(client, term),
    ...usePageQuery(30_000, 10_000, status !== 'archived'),
  });
  const pull = useManualRefresh(directory.refetch);
  const filters = statusFilters();
  const quick = chipOptions().slice(1);
  const chip: Chip = quick.find(option=>option.value===status)?.value || 'all';
  const options = [...filters.slice(0,1), ...quick.map(({value,label})=>({id:value,label})), ...filters.slice(1), {id:'archived',label:$t('已归档')}];
  const statusMatch = filters.find((item) => item.id === status)?.match || (() => true);
  const tasks = useMemo(
    () => (directory.data?.all || []).filter((task) => projectMatches(task.projectId, project) && taskMatchesChip(task, chip) && statusMatch(task.status)).sort(byNeed),
    [directory.data, chip, status, project], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const selected = selection ? tasks.filter(task => selection.includes(task.id)) : [];
  const selectedIds = selected.map(task => task.id);
  const pin = pinSelection(selected);

  async function togglePins() {
    if (pinning || !pin.ids.length) return;
    setPinning(true);
    const failed: string[] = [];
    let message = '';
    try {
      for (const id of pin.ids) {
        try { await setTaskPinned(client, id, pin.pinned); }
        catch (error) { failed.push(id); message ||= (error as Error).message; }
      }
      if (failed.length) toast(failed.length + ' / ' + pin.ids.length + ' · ' + message, true);
      else toast(pin.pinned ? $t('任务已置顶') : $t('已取消置顶'));
      await Promise.all(['tasks', 'task'].map(key => cache.invalidateQueries({ queryKey: [...scope, key] })));
      setSelection(failed.length ? failed : null);
    } finally { setPinning(false); }
  }

  function toggleSelection(id: string) {
    if (pinning) return;
    setSelection(current => {
      if (!current) return [id];
      const next = current.includes(id) ? current.filter(value => value !== id) : [...current, id];
      return next.length ? next : null;
    });
  }

  function openTask(task: TaskSummary) {
    if (selection) return toggleSelection(task.id);
    router.push({ pathname: taskListPath(task), params: { taskId: task.id } });
  }

  async function move(target: string) {
    await client.post('/api/project-tasks', moveInput(selectedIds, target));
    setMoving(false);
    setSelection(null);
    await Promise.all(['tasks', 'projects', 'task'].map(key => cache.invalidateQueries({ queryKey: [...scope, key] })));
  }

  async function act(task: TaskSummary) {
    const action = rowAction(task);
    if (!action) return;
    if (action.kind === 'archive') {
      setBusy(task.id);
      try { await archiveTask(client, task.id, toast); await directory.refetch(); }
      catch (error) { toast((error as Error).message, true); }
      finally { setBusy(null); }
      return;
    }
    if (action.kind === 'accept' && task.runs?.[0]) {
      router.push({ pathname: '/task/confirm', params: { taskId: task.id, runId: task.runs[0].id } });
      return;
    }
    router.push({ pathname: '/task/[taskId]', params: { taskId: task.id } });
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bgCanvas }}>
      <Stack.Screen options={{
        headerShown: true,
        title: selection ? $t('任务') + ' · ' + selectedIds.length : $t('任务'),
        ...headerRightOptions(selection ? <HeaderButtons>
          <HeaderButton icon={FolderInput} label={$t('移动到项目')} disabled={pinning || !selectedIds.length} onPress={() => setMoving(true)} />
          <HeaderButton icon={pin.pinned ? ArrowUpToLine : ArrowDownFromLine} label={pin.pinned ? $t('置顶') : $t('取消置顶')}
            disabled={pinning || !pin.ids.length} onPress={() => void togglePins()} />
        </HeaderButtons> : null),
      }} />
      <TabToolbar search={search} onSearchChange={text => { if (!pinning) { setSelection(null); setSearch(text); } }} placeholder={$t('搜索任务')}>
        {selection ? <IconButton icon={X} label={$t('取消')} disabled={pinning} onPress={() => setSelection(null)} /> :
          <IconButton icon={Plus} label={$t('新建任务')} onPress={() => router.push({ pathname: '/task/compose', params: { projectId: activeProject?.id } })} />}
      </TabToolbar>
      {!selection && <View style={{flexDirection:'row', alignItems:'center', paddingHorizontal:16, gap:12, borderBottomWidth:1, borderBottomColor:colors.borderSubtle}}>
        <View style={{flex:1}}><ProjectPicker directory={projects} mode="filter" value={project} onSelect={setProject}/></View>
        <StatusFilter value={status} options={options} onChange={setStatus}/>
      </View>}
      {moving && <ProjectPicker directory={projects} mode="move" value={project} onSelect={move} onDismiss={() => setMoving(false)} />}
      {status==='archived' ? <ArchivedTasks embedded project={project} search={term}/> :
      <FlatList
        ListHeaderComponent={directory.isRefetchError && directory.data ? <Txt tone="tertiary">{directory.error?.message}</Txt> : undefined}
        data={tasks}
        keyExtractor={(task) => task.id}
        renderItem={({ item }) => (
          <TaskRow
            task={item}
            project={!project && item.projectId ? projectById.get(item.projectId) : undefined}
            busy={busy === item.id}
            selected={selection?.includes(item.id)}
            // Pressability needs this handler through release to suppress the trailing tap.
            onLongPress={() => toggleSelection(item.id)}
            onPress={() => openTask(item)}
            onAction={() => void act(item)}
          />
        )}
        refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={() => { pull.onRefresh(); void projects.refetch(); }} />}
        keyboardDismissMode="on-drag"
        ListEmptyComponent={
          directory.isPending ? <LoadingState label={$t('正在读取任务')} />
            : directory.error ? <ErrorState title={$t('任务读取失败')} message={directory.error.message} onRetry={() => void directory.refetch()} />
              : directory.data?.all.length ? <EmptyState icon={ListChecks} title={$t('没有匹配的任务')} description={$t('请调整筛选条件，或清空搜索查看全部任务。')} />
                : <EmptyState icon={ListChecks} title={$t('还没有任务')} description={$t('点右上角 + 新建任务，选择团队或员工，由经理组织协作。')} />
        }
        contentContainerStyle={{ paddingBottom: 16 }}
      />}
    </View>
  );
}
