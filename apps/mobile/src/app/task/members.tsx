// Add or remove task members (the Mac's 编辑任务成员): the current manager and
// members with unfinished work stay locked; removal keeps their history.
import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams, useNavigation } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import type { TaskMembersInput } from '@/api/contracts.generated';
import { useWorkspaceKey } from '@/api/queries';
import { useCatalog } from '@/features/catalog';
import { MemberPicker } from '@/features/chats/member-picker';
import { type TaskMemberPicker, taskMemberPicker, useRunWorkspace } from '@/features/workspace/data';
import { $t, useLocale } from '@/i18n';
import { useTheme } from '@/theme';
import { Button } from '@/ui/button';
import { ErrorState, LoadingState } from '@/ui/states';
import { useToast } from '@/ui/toast';
import { noteMemberSave } from '@/workspace/crash-log';
import { useClient } from '@/workspace/session';

export default function TaskMembers() {
  useLocale();
  const { runId } = useLocalSearchParams<{ taskId: string; runId: string }>();
  const navigation = useNavigation();
  const { colors } = useTheme();
  const client = useClient();
  const toast = useToast();
  const scope = useWorkspaceKey();
  const queryClient = useQueryClient();
  const workspace = useRunWorkspace(runId);
  const catalog = useCatalog();
  const data = workspace.data;
  const [selected, setSelected] = useState<string[] | null>(null);
  const [saving, setSaving] = useState<TaskMemberPicker | null>(null);
  const screen = <Stack.Screen options={{ title: $t('任务成员') }} />;
  if (workspace.isPending || catalog.isPending) return <>{screen}<LoadingState screen /></>;
  if (!data || (workspace.error && !saving)) return <>{screen}<ErrorState message={workspace.error?.message || ''} onRetry={() => void workspace.refetch()} /></>;

  // Live updates can arrive before PUT resolves. Keep the same rows and locks
  // until this screen unmounts instead of moving a selected row during pop.
  const picker = taskMemberPicker(data, catalog.data?.agents ?? [], saving);
  const chosen = selected ?? picker.currentIds;
  const { run } = data;

  async function save() {
    if (saving || !selected) return;
    noteMemberSave('saving');
    setSaving(picker);
    try {
      await client.put(`/api/runs/${encodeURIComponent(run.id)}/members`, { memberAgentIds: chosen } satisfies TaskMembersInput);
    } catch (error) {
      if (navigation.isFocused()) noteMemberSave('failed');
      setSaving(null);
      toast((error as Error).message, true);
      return;
    }
    // Invalidate only task data. If the user already left, refresh the visible page now.
    const focused = navigation.isFocused();
    if (focused) noteMemberSave('saved');
    for (const key of [['run', run.id], ['task', run.taskId], ['tasks']]) {
      void queryClient.invalidateQueries({ queryKey: [...scope, ...key], refetchType: focused ? 'none' : 'active' });
    }
    toast($t('任务成员已更新。'));
    if (focused) router.back();
  }

  return (
    <View pointerEvents={saving ? 'none' : 'auto'} style={{ flex: 1, backgroundColor: colors.bgCanvas }}>
      {screen}
      <MemberPicker agents={picker.choices} selected={chosen} onChange={setSelected} locked={picker.locked} />
      <View style={{ position: 'absolute', left: 0, right: 0, bottom: 0, padding: 12, paddingBottom: 28, backgroundColor: colors.bgSubtle, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
        <Button variant="primary" size="lg" label={$t('保存成员（{0} 人）', [chosen.length])} loading={Boolean(saving)} disabled={selected === null} onPress={() => void save()} />
      </View>
    </View>
  );
}
