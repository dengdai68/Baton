import { Stack } from 'expo-router';
import { Image } from 'expo-image';
import { View } from 'react-native';

import { runtimeLabel } from '@shared/runtime-providers.mjs';
import { useApi } from '@/api/queries';
import { useRuntimeProfiles } from '@/features/settings';
import { $t, useLocale } from '@/i18n';
import { useTheme } from '@/theme';
import { GroupedPage, GroupedRow, GroupedSection } from '@/ui/grouped';
import { ErrorState, LoadingState } from '@/ui/states';
import { Txt } from '@/ui/text';

// The phone only reads the service host's version status and shares the desktop artwork.
const icons: Record<string, number> = {
  'antigravity': require('../../../../../web/icons/runtime-antigravity.svg'),
  'grok': require('../../../../../web/icons/runtime-grok.svg'),
  'muse': require('../../../../../web/icons/runtime-muse.svg'),
  'trae': require('../../../../../web/icons/runtime-trae.svg'),
  'qoder': require('../../../../../web/icons/runtime-qoder.svg'),
  'claude-code': require('../../../../../web/icons/runtime-claude-code.svg'),
  'codex': require('../../../../../web/icons/runtime-codex.svg'),
  'cursor': require('../../../../../web/icons/runtime-cursor.svg'),
  'dsh': require('../../../../../web/icons/runtime-dsh.svg'),
  'gemini': require('../../../../../web/icons/runtime-gemini.svg'),
  'kimi': require('../../../../../web/icons/runtime-kimi.svg'),
  'opencode': require('../../../../../web/icons/runtime-opencode.svg'),
  'pi': require('../../../../../web/icons/runtime-pi.svg'),
  'qwen': require('../../../../../web/icons/runtime-qwen.svg'),
};

function RuntimeVersion({ id }: { id: string }) {
  const { data } = useApi<{current?: string; latest?: string; phase: string}>(
    '/api/settings/runtime-profiles/' + encodeURIComponent(id) + '/update-status', undefined,
    { refetchInterval: query => ['checking','updating'].includes(query.state.data?.phase || '') ? 2000 : 30000 },
  );
  if (!data?.current) return null;
  const target = data.latest && ['available','updating'].includes(data.phase) ? ' → ' + data.latest : '';
  return <Txt variant="caption" tone="secondary">{data.current + target}</Txt>;
}

const optionLabel = (value: string) => value.replace(/^[a-z]/, (char) => char.toUpperCase());

export default function RuntimeSettings() {
  useLocale();
  const { colors, metrics } = useTheme();
  const profiles = useRuntimeProfiles();
  const rows = profiles.data?.profiles || [];
  return (
    <>
      <Stack.Screen options={{ title: $t('运行时') }} />
      {profiles.isPending ? <LoadingState /> : profiles.error ? <ErrorState message={profiles.error.message} onRetry={() => void profiles.refetch()} /> : (
        <GroupedPage>
          <GroupedSection footer={$t('启用的运行时可被员工选择。模型与思考等级留空时使用 CLI 默认配置；在 Mac 的 设置 → 运行时 中修改。')}>
            {rows.map((profile) => {
              const label = runtimeLabel(profile.provider);
              const available = Boolean(profile.installed && profile.enabled);
              const availability = profile.installed ? (profile.enabled ? $t('可用') : $t('已停用')) : $t('未安装');
              return (
                <GroupedRow key={profile.id} title={label} numberOfLines={2}
                  leading={(
                    <View style={{ width: 34, height: 34, borderRadius: metrics.radius.sm, backgroundColor: '#f7f7fa', alignItems: 'center', justifyContent: 'center' }}>
                      <Image source={icons[profile.provider]} style={{width: 22, height: 22}} contentFit="contain" />
                    </View>
                  )}
                  subtitle={[profile.model ? profile.model : $t('CLI 默认模型'), profile.effort ? optionLabel(profile.effort) : $t('默认思考等级')].join(' · ')}
                  trailing={(
                    <View style={{ alignItems: 'flex-end', gap: 2 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: available ? colors.stDone : colors.textDisabled }} />
                        <Txt variant="small" tone={available ? 'done' : 'tertiary'}>{availability}</Txt>
                      </View>
                      {profile.installed ? <RuntimeVersion id={profile.id} /> : null}
                    </View>
                  )} />
              );
            })}
          </GroupedSection>
        </GroupedPage>
      )}
    </>
  );
}
