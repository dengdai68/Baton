import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, Ellipsis, Folder, ListChecks, Plus, X } from 'lucide-react-native';
import { useState } from 'react';
import { SectionList, KeyboardAvoidingView, Modal, Pressable, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { withProjectColors } from '@shared/console-projections.mjs';
import type { TaskCreateProjectInput, TaskUpdateProjectInput } from '@/api/contracts.generated';
import { useFocusedInterval, useWorkspaceKey } from '@/api/queries';
import { $t } from '@/i18n';
import { useTheme } from '@/theme';
import { Button } from '@/ui/button';
import { Field, TextField } from '@/ui/form';
import { IconButton } from '@/ui/icon-button';
import { Txt } from '@/ui/text';
import { SearchField } from '@/ui/toolbar';
import { ErrorState, LoadingState } from '@/ui/states';
import { useClient } from '@/workspace/session';
import { ALL, NONE, type Project, type ProjectDirectory, projectSections } from './projects';

function coloredDirectory(data: ProjectDirectory) {
  return {...data, projects:withProjectColors(data.projects)};
}

export function useProjects(enabled = true) {
  const client = useClient();
  return useQuery({
    queryKey: [...useWorkspaceKey(), 'projects'],
    queryFn: () => client.get<ProjectDirectory>('/api/projects'),
    select: coloredDirectory,
    refetchInterval: useFocusedInterval(30000),
    enabled,
    staleTime: 10000,
  });
}

type Props = {
  directory: ReturnType<typeof useProjects>;
  value: string; mode: 'filter' | 'form' | 'move'; newName?: string;
  onSelect: (id: string, newName?: string) => void | Promise<void>;
  onDismiss?: () => void;
};

function FolderIcon({ project }: { project?: Project }) {
  const { colors, scheme } = useTheme();
  const tint = project?.tint?.[scheme] || colors.textSecondary;
  return <Folder size={17} color={tint} fill={tint} fillOpacity={0.24} />;
}

export function ProjectPicker(props: Props) {
  const { value, mode, newName, directory } = props;
  const { colors, scheme } = useTheme();
  const [open, setOpen] = useState(false);
  const selected = directory.data?.projects.find(item => item.id === value);
  const label = newName || selected?.name || (value === ALL && mode === 'filter' ? $t('全部任务') :
    value === NONE || !value ? $t('未加入项目') : $t('项目'));
  function close() { setOpen(false); props.onDismiss?.(); }
  return <>
    {mode !== 'move' && <Pressable accessibilityRole="button" accessibilityLabel={$t('所属项目') + ' ' + label}
      onPress={() => setOpen(true)} style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
       {mode==='filter' && value===ALL ? <ListChecks size={17} color={colors.textSecondary}/> : <FolderIcon project={selected} />}
      <Txt color={selected?.tint?.[scheme]} weight="medium" style={{ flexShrink: 1 }} numberOfLines={1}>{label}</Txt>
      <ChevronDown size={15} color={colors.textSecondary} />
    </Pressable>}
    {(open || mode === 'move') && <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <ProjectList {...props} close={close} />
    </Modal>}
  </>;
}

function ProjectList({ mode, value, newName, directory, onSelect, close }: Props & { close: () => void }) {
  const client = useClient();
  const cache = useQueryClient();
  const scope = useWorkspaceKey();
  const { colors, scheme } = useTheme();
  const [editing, setEditing] = useState<Project | 'new'>();
  const [name, setName] = useState('');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const current = editing && editing !== 'new' ? editing : undefined;
  const filter = mode === 'filter';
  const [showArchived,setShowArchived] = useState(false);
  const {sections, expanded, archivedCount, empty} = projectSections(directory.data?.projects || [], search, filter, showArchived);
  function edit(project?: Project) {
    setName(project?.name || newName || ''); setEditing(project ?? 'new'); setError('');
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError(''); setBusy(true);
    try { await action(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  async function select(id: string, draftName?: string) { await onSelect(id, draftName); close(); }
  async function save(archive = false) {
    const input: TaskCreateProjectInput = { name: name.trim() };
    // Let Store create the project and task together. Cancelling the composer leaves no empty project.
    if (mode === 'form') return select(NONE, input.name);
    const update: TaskUpdateProjectInput = archive ? { archived: !current?.archivedAt } : input;
    const { project } = current
      ? await client.put<{project: Project}>('/api/projects/' + encodeURIComponent(current.id), update)
      : await client.post<{project: Project}>('/api/projects', input);
    await cache.invalidateQueries({ queryKey: [...scope, 'projects'] });
    if (!current) return select(project.id);
    if (project.archivedAt && value === project.id) return select(ALL);
    setEditing(undefined);
  }
  function row(id: string, label: string, project?: Project) {
    const checked = !newName && value === id;
    return <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: colors.borderSubtle }}>
      <Pressable accessibilityRole="button" accessibilityState={{ selected: checked }} disabled={busy}
        onPress={() => void run(() => select(id))} style={{ flex: 1, minHeight: 50, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        {id === ALL ? <ListChecks size={17} color={colors.textSecondary} /> : <FolderIcon project={project} />}
        <Txt numberOfLines={2} style={{ flex: 1 }} color={project?.tint?.[scheme]}>{label}</Txt>
        {project?.archivedAt && <Txt variant="small" tone="secondary">{$t('已归档')}</Txt>}
        {checked && <Check size={18} color={colors.accentText} />}
      </Pressable>
      {filter && project && <IconButton icon={Ellipsis} label={$t('管理项目') + ' ' + project.name} disabled={busy} onPress={() => edit(project)} />}
    </View>;
  }
  const title = editing ? current ? $t('管理项目') : $t('新建项目') : mode === 'move' ? $t('移动到项目') : $t('项目列表');
  return <SafeAreaView style={{ flex: 1, backgroundColor: colors.bgCanvas, paddingHorizontal: 16 }}>
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1, gap: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 8, minHeight: 52 }}>
        {current && <FolderIcon project={current}/>}
        <Txt variant="titleSm" weight="semibold" style={{ flex: 1 }}>{title}</Txt>
        {!editing && mode !== 'move' && <IconButton icon={Plus} label={$t('新建项目')} onPress={() => edit()} />}
        <IconButton icon={X} label={$t('关闭')} disabled={busy} onPress={close} />
      </View>
      {error ? <Txt accessibilityRole="alert" color={colors.stFailed}>{error}</Txt> : null}
      {editing ? <>
        <Field label={$t('项目名称')}><TextField accessibilityLabel={$t('项目名称')} value={name} onChangeText={setName} autoFocus maxLength={100} editable={!busy} /></Field>
        <Button variant="primary" label={$t('确认')} disabled={busy || !name.trim()} onPress={() => void run(() => save())} />
        {current && <Button label={current.archivedAt ? $t('恢复项目') : $t('归档项目')} disabled={busy} onPress={() => void run(() => save(true))} />}
        <Button variant="ghost" label={$t('取消')} disabled={busy} onPress={() => { setEditing(undefined); setError(''); }} />
      </> : <>
        <SearchField value={search} onChangeText={setSearch} placeholder={$t('搜索项目')} />
        {directory.isPending ? <LoadingState /> : directory.error ? <ErrorState message={directory.error.message} onRetry={() => void directory.refetch()} /> :
          <SectionList keyboardShouldPersistTaps="handled" sections={sections} stickySectionHeadersEnabled={false}
            renderSectionHeader={({section})=>section.archived ?
              <Pressable disabled={!!search.trim()} accessibilityRole="button" accessibilityState={{expanded}}
                onPress={()=>setShowArchived(!showArchived)} style={{minHeight:46,flexDirection:'row',alignItems:'center',gap:6}}>
                {expanded ? <ChevronDown color={colors.textSecondary} size={16}/> : <ChevronRight color={colors.textSecondary} size={16}/>}
                <Txt tone="secondary" weight="medium">{$t('已归档项目')} · {archivedCount}</Txt>
              </Pressable> : <Txt style={{paddingVertical:12}} weight="medium" tone="secondary">{$t('项目列表')} · {section.data.length}</Txt>}
            keyExtractor={p => p.id}
            ListHeaderComponent={<>{filter && row(ALL, $t('全部任务'))}{row(NONE, $t('未加入项目'))}</>}
            renderItem={({ item }) => row(item.id, item.name, item)}
            ListFooterComponent={search && empty ? <Txt tone="secondary" style={{ paddingVertical: 14 }}>{$t('未找到项目')}</Txt> : undefined} />}
      </>}
    </KeyboardAvoidingView>
  </SafeAreaView>;
}
