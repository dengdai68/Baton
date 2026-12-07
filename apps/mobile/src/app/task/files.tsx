// The task header opens the working directory and Git changes.
import { Stack, useLocalSearchParams } from 'expo-router';
import { View } from 'react-native';

import { FilesPanel } from '@/features/workspace/files';
import { useTaskDetail } from '@/features/workspace/data';
import { $t, useLocale } from '@/i18n';
import { useTheme } from '@/theme';
import { useContentTopInset } from '@/ui/header';
import { LoadingState } from '@/ui/states';

export default function TaskFiles() {
  useLocale();
  const { taskId, runId: runParam } = useLocalSearchParams<{ taskId: string; runId?: string }>();
  const { colors } = useTheme();
  const topInset = useContentTopInset();
  const task = useTaskDetail(taskId);
  const runId = runParam || task.data?.runs?.[0]?.id;
  return (
    <View style={{ flex: 1, paddingTop: topInset, backgroundColor: colors.bgCanvas }}>
      <Stack.Screen options={{ title: $t('文件') }} />
      {runId ? <FilesPanel key={runId} taskId={taskId} runId={runId} /> : <LoadingState />}
    </View>
  );
}
