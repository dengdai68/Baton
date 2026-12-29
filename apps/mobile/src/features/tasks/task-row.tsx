// Two-line task card: title (one line, ellipsis); then time · status and the
// row's single next step as an icon on the right. Pinned tasks show a pin mark.
import { ArrowUpToLine, CheckCircle2, Circle } from 'lucide-react-native';
import { Pressable, View } from 'react-native';

import { formatRelativeTime } from '@shared/console-projections.mjs';
import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { IconButton } from '@/ui/icon-button';
import { StatusIcon } from '@/ui/status';
import { Txt } from '@/ui/text';
import type { Project } from './projects';
import { rowAction, type TaskSummary, taskRowStatus } from './model';

export function TaskRow({ task, project, onPress, onLongPress, onAction, busy, selected }: { project?: Project; selected?: boolean; onLongPress?: () => void; task: TaskSummary; onPress: () => void; onAction: () => void; busy?: boolean }) {
  const { colors, scheme } = useTheme();
  const status = taskRowStatus(task);
  const workflow = [task.workflowSnapshot?.name,...(task.workflowSnapshot?.active || []).map(n=>n.title+' · '+(n.status==='blocked'?$t('已阻塞'):$t('进行中')))].filter(Boolean).join(' · ');
  const action = selected === undefined ? rowAction(task) : null;
  const Selection = selected ? CheckCircle2 : Circle;
  const attention = ['awaiting_human', 'awaiting_acceptance'].includes(task.status);
  const failed = ['failed', 'blocked'].includes(task.status);
  return (
    <Pressable
      accessibilityRole={selected === undefined ? 'button' : 'checkbox'}
      accessibilityState={{ checked: selected }}
      accessibilityLabel={task.title + '，' + (task.pinnedAt ? $t('已置顶') + '，' : '') + status.label + ' ' + workflow}
      // The row is one accessibility element, so its icon action is offered as a VoiceOver action.
      accessibilityActions={[
        {name:'activate'},
        ...(action ? [{name:'rowAction', label:action.label}] : []),
        ...(onLongPress ? [{name:'select', label:$t('移动到项目') + ' / ' + (task.pinnedAt ? $t('取消置顶') : $t('置顶'))}] : []),
      ]}
      onAccessibilityAction={({ nativeEvent }) => { if (nativeEvent.actionName === 'select') onLongPress?.(); else if (nativeEvent.actionName === 'rowAction') onAction(); else onPress(); }}
      onLongPress={onLongPress}
      onPress={onPress}
      style={({ pressed }) => ({ paddingLeft: 16, paddingRight: 10, paddingTop: 12, paddingBottom: 10, gap: 4, backgroundColor: pressed ? colors.bgHover : colors.bgCanvas, borderBottomWidth: 1, borderBottomColor: colors.borderSubtle })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingRight: 6 }}>
        {selected !== undefined && <Selection size={18} color={selected ? colors.accentText : colors.textTertiary} />}
        {task.pinnedAt ? <ArrowUpToLine size={13} color={colors.textTertiary} accessibilityLabel={$t('已置顶')} /> : null}
        <Txt weight="medium" numberOfLines={1} ellipsizeMode="tail" style={{ flex: 1 }}>{task.title}</Txt>
        {project && <Txt variant="small" weight="medium" numberOfLines={1} color={project.tint?.[scheme]} style={{maxWidth:'36%'}}>{project.name}</Txt>}
      </View>
      {!!workflow && <Txt variant="caption" tone="secondary" numberOfLines={1}>{workflow}</Txt>}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32 }}>
        <Txt variant="small" tone="tertiary" numeric>{formatRelativeTime(task.updatedAt)}</Txt>
        <Txt variant="small" tone="tertiary">·</Txt>
        <StatusIcon status={task.status} size={14} />
        <Txt variant="small" tone={attention ? 'attention' : failed ? 'danger' : 'secondary'} numberOfLines={1} style={{ flex: 1 }}>
          {status.label}{status.detail ? ' · ' + status.detail : ''}
        </Txt>
        {action ? <IconButton icon={action.icon} label={action.label} tone={action.tone} tinted size={32} loading={busy} onPress={onAction} /> : null}
      </View>
    </Pressable>
  );
}
