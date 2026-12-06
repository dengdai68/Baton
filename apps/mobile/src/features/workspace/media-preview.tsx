import { useQuery } from '@tanstack/react-query';
import { useEvent } from 'expo';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { useVideoPlayer, VideoView } from 'expo-video';
import { FileText, Pause, Play } from 'lucide-react-native';
import { useState } from 'react';
import { Pressable, View } from 'react-native';

import { ApiError } from '@/api/client';
import { useWorkspaceKey } from '@/api/queries';
import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { IconButton } from '@/ui/icon-button';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { Txt } from '@/ui/text';
import { useClient } from '@/workspace/session';

/** Format player seconds as a readable elapsed or total time. */
function timestamp(time: number) {
  const seconds = Math.max(0, Math.floor(time) || 0);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

/** Play a cached audio file with a touch- and accessibility-adjustable seek bar. */
function AudioPreview({ uri }: { uri: string }) {
  const player = useAudioPlayer(uri);
  const status = useAudioPlayerStatus(player);
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const duration = Number.isFinite(status.duration) ? status.duration : 0;
  const fraction = duration > 0 ? Math.min(1, Math.max(0, status.currentTime / duration)) : 0;
  const seek = (time: number) => player.seekTo(Math.min(duration, Math.max(0, time)));
  if (status.error || status.playbackState === 'failed') return <ErrorState message={$t('当前格式无法在应用内播放')} />;
  return (
    <View style={{ padding: 16, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <IconButton icon={status.playing ? Pause : Play} label={status.playing ? $t('暂停') : $t('播放')} size={44}
          disabled={!status.isLoaded} onPress={() => {
            if (status.playing) player.pause();
            else if (duration > 0 && status.currentTime >= duration) void seek(0).then(() => player.play());
            else player.play();
          }} />
        <Pressable accessibilityRole="adjustable" accessibilityLabel={$t('播放进度')}
          accessibilityValue={{ min: 0, max: 100, now: Math.round(fraction * 100), text: timestamp(status.currentTime) }}
          accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
          onAccessibilityAction={({ nativeEvent }) => void seek(status.currentTime + (nativeEvent.actionName === 'increment' ? 10 : -10))}
          onLayout={event => setWidth(event.nativeEvent.layout.width)}
          onPress={event => { if (width > 0) void seek(duration * event.nativeEvent.locationX / width); }}
          disabled={!duration} style={{ flex: 1, minHeight: 44, justifyContent: 'center' }}>
          <View pointerEvents="none" style={{ height: 5, borderRadius: 3, backgroundColor: colors.border }}>
            <View style={{ width: `${fraction * 100}%`, height: 5, borderRadius: 3, backgroundColor: colors.accentText }} />
          </View>
        </Pressable>
      </View>
      <Txt variant="caption" numeric tone="secondary">{timestamp(status.currentTime)} / {timestamp(duration)}</Txt>
    </View>
  );
}

/** Native video controls provide play, pause, scrubbing and fullscreen. */
function VideoPreview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  if (status === 'error') return <ErrorState message={$t('当前格式无法在应用内播放')} />;
  return <VideoView player={player} nativeControls fullscreenOptions={{ enable: true }} contentFit="contain" style={{ width: '100%', aspectRatio: 16 / 9 }} />;
}

/** Use the paired transport for the download. Native player hooks release their decoder on unmount. */
export function CachedMediaPreview({ path, name, version, bytes, kind }: {
  path: string; name: string; version: string; bytes: number; kind: 'audio' | 'video';
}) {
  const client = useClient();
  const scope = useWorkspaceKey();
  const [received, setReceived] = useState(0);
  const file = useQuery({
    queryKey: [...scope, 'media-file', path, version, bytes],
    queryFn: () => {
      setReceived(0);
      return client.file(path, { fileName: name, onProgress: setReceived });
    },
    staleTime: Infinity,
    retry: false,
  });
  if (file.error instanceof ApiError && file.error.status === 413) return <EmptyState icon={FileText} title={$t('文件较大，建议在 Mac 上查看')} />;
  if (file.error) return <ErrorState message={file.error.message} onRetry={() => void file.refetch()} />;
  if (!file.data) return <LoadingState label={$t('正在下载媒体… {0}%', [Math.min(100, Math.floor(received * 100 / bytes))])} />;
  return kind === 'video' ? <VideoPreview uri={file.data} /> : <AudioPreview uri={file.data} />;
}
