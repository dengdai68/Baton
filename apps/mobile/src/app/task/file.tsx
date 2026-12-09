// File preview: working file, saved snapshot or Git diff.
import { Stack, useLocalSearchParams } from 'expo-router';

import { FilePreview } from '@/features/workspace/files';

export default function File() {
  const { runId, path, source, artifactId } = useLocalSearchParams<{ runId: string; path: string; source: 'working' | 'artifact' | 'diff'; artifactId?: string }>();
  return (
    <>
      <Stack.Screen options={{ title: path.split('/').pop() || path }} />
      <FilePreview key={JSON.stringify([runId, source, path, artifactId])} runId={runId} path={path} source={source || 'working'} artifactId={artifactId} />
    </>
  );
}
