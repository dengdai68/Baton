// Create or edit a task draft or automation. The form expands team selections
// into members and validates its request against the corresponding HTTP contract.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router } from 'expo-router';
import { ChevronDown, Search, Star } from 'lucide-react-native';
import { useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Pressable, ScrollView, View } from 'react-native';

import { automations } from '@shared/contracts/automations.mjs';
import { tasks } from '@shared/contracts/tasks.mjs';
import { validateInput } from '@shared/contracts/validate.mjs';
import type { AutomationCreateInput, AutomationUpdateInput, TaskCreateInput, TaskUpdateInput } from '@/api/contracts.generated';
import { useWorkspaceKey } from '@/api/queries';
import { memberSelectionIssue, saveDraft } from '@/features/tasks/drafts';
import { type Catalog, useCatalog } from '@/features/catalog';
import { $t, $tm } from '@/i18n';
import { monoFont, useTheme } from '@/theme';
import { Avatar, GroupAvatar } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { Image } from 'expo-image';
import { pickFiles, pickImages, type LocalAttachment } from '@/lib/attachments';
import { uploadAttachmentIds } from '@/api/attachments';
import { Composer, ComposerLayout } from '@/ui/composer';
import { ChoiceRow, Field, TextField } from '@/ui/form';
import { ErrorState, LoadingState, Notice } from '@/ui/states';
import { Tag } from '@/ui/status';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';

import { ProjectPicker, useProjects } from './project-picker';
import { NONE, taskProject } from './projects';

function TaskThumbnail({taskId, file}: {taskId: string; file: LocalAttachment}) {
  const client = useClient();
  const scope = useWorkspaceKey();
  const {data} = useQuery({
    queryKey: [...scope, 'attachment-thumbnail', 'tasks', taskId, file.key],
    queryFn: () => client.file(`/api/tasks/${taskId}/attachments/${file.key}?preview=1&thumbnail=1`, { fileName: 'thumbnail.png', cacheKey: 'thumbnail:' + file.key }),
    staleTime: Infinity,
  });
  return data ? <Image source={{uri:data}} accessibilityLabel={file.name} style={{width:56,height:56,borderRadius:6}} /> :
    <Txt variant="caption" numberOfLines={2}>{file.name}</Txt>;
}

export type TaskSource = {
  attachments?: Array<{id:string; name:string}>;
  projectId?: string | null;
  id: string; title: string; objective: string; memberAgentIds?: string[]; managerAgentId?: string;
  workflowTemplateId?: string | null; workflowSnapshot?: { name?: string } | null; cron?: string; enabled?: boolean;
  memberSnapshots?: Array<{ id: string; name: string }>; managerSnapshot?: { id: string; name: string };
};

type Errors = Partial<Record<'title' | 'objective' | 'members' | 'cron', string>>;

type FormProps = {
  fromChat?: {source:NonNullable<TaskCreateInput['sourceChat']>;content:string;members:string[]};
  presetProjectId?: string;
  automation?: boolean; existing?: TaskSource | null; presetTeamId?: string; onStart?: (taskId: string) => Promise<void>;
};
export function TaskForm(props: FormProps) {
  const catalog = useCatalog();
  if (catalog.isPending) return <LoadingState screen label={$t('正在读取成员与工作流')} />;
  if (catalog.error) return <ErrorState title={$t('配置读取失败')} message={catalog.error.message} onRetry={() => void catalog.refetch()} />;
  return <TaskFormBody catalog={catalog.data} {...props} />;
}

function TaskFormBody({ catalog, fromChat, automation = false, existing, presetTeamId, presetProjectId, onStart }: FormProps & { catalog: Catalog }) {
  const projects = useProjects(!automation);
  const [project, setProject] = useState<{ id: string; name?: string }>({ id: existing?.projectId || presetProjectId || NONE });
  const { colors, metrics } = useTheme();
  const client = useClient();
  const toast = useToast();
  const scope = useWorkspaceKey();
  const queryClient = useQueryClient();
  const candidates = useMemo(() => catalog.agents.filter(agent => agent.status === 'active'), [catalog.agents]);
  const byId = useMemo(() => new Map(candidates.map(agent => [agent.id, agent])), [candidates]);
  const teams = useMemo(() => catalog.teams.filter(team => team.status === 'active'), [catalog.teams]);
  const expand = (memberIds: string[]) => memberIds.filter(id => byId.has(id));
  const presetTeam = presetTeamId ? teams.find((team) => team.id === presetTeamId) : null;
  const [title, setTitle] = useState(existing?.title || fromChat?.content.trim().split('\n')[0].slice(0,70) || '');
  const [files, setFiles] = useState<LocalAttachment[]>(() => (existing?.attachments || []).map(file => ({
    key:file.id, name:file.name, uri:'', uploaded:file,
  })));
  async function addFiles(kind: 'file' | 'image') {
    try {
      const picked = await (kind === 'file' ? pickFiles() : pickImages());
      if (picked.some(file => (file.size || 0) > 20 * 1024 * 1024)) {
        toast($t('附件最大 20 MiB'), true);
        return;
      }
      if (files.length + picked.length > 10) toast($t('每条消息最多 10 个附件'), true);
      setFiles(current => [...current, ...picked].slice(0, 10));
    } catch (error) { toast(error instanceof Error ? error.message : $t('发送失败'), true); }
  }
  const [objective, setObjective] = useState(existing?.objective || fromChat?.content || '');
  const [cron, setCron] = useState(existing?.cron || '0 9 * * 1-5');
  const [members, setMembers] = useState<string[]>(existing?.memberAgentIds || (fromChat && expand(fromChat.members)) || (presetTeam ? expand(presetTeam.memberAgentIds) : []));
  const [manager, setManager] = useState<string | null>(existing?.managerAgentId || null);
  const [workflow, setWorkflow] = useState(existing?.workflowTemplateId || '');
  const [sheet,setSheet] = useState<'members'|'workflow'>();
  function dismiss() { setSheet(undefined); setQuery(''); }
  const [query, setQuery] = useState('');
  const [showErrors, setShowErrors] = useState(false);
  const submitting = useRef(false);
  const [saving, setSaving] = useState<string | null>(null);
  const knownWorkflow = !workflow || catalog.workflowTemplates.some((template) => template.id === workflow);
  const unavailable = members.filter(id => !byId.has(id));
  const nameOf = (id: string) => catalog.agents.find((agent) => agent.id === id)?.name || existing?.memberSnapshots?.find((agent) => agent.id === id)?.name || $t('已删除员工 {0}', [id.slice(0, 8)]);
  const filter = query.trim().toLowerCase();
  const choices = useMemo(() => [...teams, ...candidates], [teams, candidates]);
  const memberOptions = sheet === 'members'
    ? [...choices, ...unavailable.map(id => ({ id, name: nameOf(id), missing: true }))]
        .filter(item => !filter || item.name.toLowerCase().includes(filter))
    : [];

  if (!candidates.length) return <View style={{ padding: 16 }}><Notice tone="attention" text={$t('请先创建或启用数字员工。')} /></View>;

  function toggle(id: string) {
    setMembers((current) => (current.includes(id) ? current.filter((value) => value !== id) : [...current, id]));
    if (manager === id) setManager(null);
  }
  function toggleTeam(memberIds: string[]) {
    const ids = expand(memberIds);
    const all = ids.every((id) => members.includes(id));
    setMembers((current) => (all ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])]));
    if (all && manager && ids.includes(manager)) setManager(null);
  }

  // Once submitted, keep field feedback in sync with edits and team changes.
  const validation: Errors = {};
  if (!title.trim()) validation.title = $t('请填写任务标题。');
  if (!objective.trim()) validation.objective = $t('请描述任务目标、范围或关键约束。');
  const selectionIssue = memberSelectionIssue(members, manager, unavailable);
  if (selectionIssue === 'empty') validation.members = $t('请至少选择一位员工。');
  if (selectionIssue === 'unavailable') validation.members = $t('已选成员不可用，请移除后重新选择。');
  if (selectionIssue === 'manager') validation.members = $t('点击已选员工，指定一位本次经理。');
  if (automation && !cron.trim()) validation.cron = $t('请填写 Cron 表达式。');
  const errors: Errors = showErrors ? validation : {};

  async function submit(mode: 'draft' | 'start' | 'disabled') {
    const input = {
      ...(!automation && taskProject(project.id, project.name)),
      ...(fromChat && {sourceChat:fromChat.source}), title: title.trim(), objective, workflowTemplateId: workflow, memberAgentIds: members, managerAgentId: manager ?? '',
    } satisfies TaskCreateInput & TaskUpdateInput;
    const enabled = existing ? existing.enabled : mode !== 'disabled';
    const schedule = automation ? {
      ...input, cron: cron.trim(), ...(enabled === undefined ? {} : { enabled }),
    } satisfies AutomationCreateInput & AutomationUpdateInput : null;
    const schema = (automation ? automations : tasks)[existing ? 'update' : 'create'].body;
    const issue = validateInput(schedule ?? input, schema);
    if (issue) {
      toast($tm(issue.message), true);
    }
    setShowErrors(true);
    if (issue || Object.keys(validation).length) return;
    if (submitting.current) return;
    submitting.current = true;
    setSaving(mode);
    try {
      if (schedule) {
        await (existing ? client.put(`/api/automations/${existing.id}`, schedule) : client.post('/api/automations', schedule));
        await queryClient.invalidateQueries({ queryKey: scope });
        toast(existing ? $t('自动化已保存。') : $t('自动化已创建。'));
        router.back();
        return;
      }
      const attachments = files.length || existing?.attachments?.length
        ? {attachmentIds: await uploadAttachmentIds(client, '/api/tasks/attachments', files)} : {};
      const saved = await saveDraft(client, {...input, ...attachments}, existing?.id);
      await queryClient.invalidateQueries({ queryKey: scope });
      if (mode !== 'start') {
        toast(existing ? $t('草稿修改已保存。') : $t('草稿已保存，点击启动开始执行。'));
        router.back();
        return;
      }
      router.back();
      try {
        await onStart?.(saved.task.id);
        await queryClient.invalidateQueries({ queryKey: scope });
      } catch (error) {
        // Creating and starting are separate commands: the saved draft stays.
        toast($t('{0}，但未能启动 Run：{1}。任务已保留在任务中心，可再次启动。', [existing ? $t('任务修改已保存') : $t('任务已创建'), (error as Error).message]), true);
      }
    } catch (error) {
      toast((error as Error).message, true);
    } finally {
      submitting.current = false;
      setSaving(null);
    }
  }

  return (
    <ComposerLayout style={{ flex: 1 }} keyboardVerticalOffset={64}>
      <ScrollView style={{ flex: 1 }} contentInsetAdjustmentBehavior="automatic" keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 16 }}>
        <View style={{ padding: 16, paddingBottom: 0 }}>
          <Field label={automation ? $t('自动化名称') : $t('任务标题')} required error={errors.title}>
            <TextField value={title} onChangeText={setTitle} placeholder={$t('例如：订单结算页重构')} invalid={Boolean(errors.title)} accessibilityLabel={automation ? $t('自动化名称') : $t('任务标题')} />
          </Field>
          {!automation && <Field label={$t('所属项目')}>
            <ProjectPicker directory={projects} mode="form" value={project.id} newName={project.name} onSelect={(id, name) => setProject({ id, name })} />
          </Field>}
          <Field label={$t('内容描述')} required error={errors.objective}>
            {automation ? <TextField value={objective} onChangeText={setObjective} multiline placeholder={$t('描述要完成的事、背景和要求…')} invalid={Boolean(errors.objective)} accessibilityLabel={$t('内容描述')} style={{ minHeight: 140 }} /> : (
              <Composer value={objective} onChange={setObjective} inputLabel={$t('内容描述')} inputHeight={104}
                placeholder={$t('描述要完成的事、背景和要求…')} invalid={Boolean(errors.objective)}
                attachments={files} onAttach={addFiles} hideSubmit disabled={Boolean(saving)} onSend={() => {}}
                savedThumbnail={existing ? file => <TaskThumbnail taskId={existing.id} file={file} /> : undefined}
                onRemoveAttachment={saving ? undefined : key => setFiles(current => current.filter(file => file.key !== key))} />
            )}
          </Field>
          {automation ? (
            <Field label={$t('Cron · 分 时 日 月 周')} required error={errors.cron} hint={$t('例如 0 9 * * 1-5 表示工作日 9:00。')}>
              <TextField value={cron} onChangeText={setCron} autoCapitalize="none" autoCorrect={false} placeholder="0 9 * * 1-5" invalid={Boolean(errors.cron)} style={{ fontFamily: monoFont }} accessibilityLabel="Cron" />
            </Field>
          ) : null}
        </View>

        <Pressable accessibilityRole="button" onPress={()=>setSheet('members')} style={{flexDirection:'row',alignItems:'center',paddingHorizontal:16,minHeight:52,gap:8}}>
          <Txt weight="semibold">{$t('任务成员')}</Txt>
          <Txt tone="secondary" numberOfLines={1} style={{flex:1,textAlign:'right'}}>{members.length ? members.map(nameOf).join('、') : $t('添加团队或数字员工')}</Txt>
          <ChevronDown size={16} color={colors.textSecondary}/>
        </Pressable>
        {errors.members ? <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}><Notice tone="failed" text={errors.members} /></View> : null}
        {members.length ? (
          <View style={{ marginHorizontal: 16, marginBottom: 12, padding: 12, gap: 8, borderRadius: metrics.radius.md, backgroundColor: colors.bgSubtle, borderWidth: 1, borderColor: colors.borderSubtle }}>
            <Txt variant="small" weight="semibold" tone="secondary">{$t('本次经理（点选一位已选员工）')}</Txt>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {members.map((id) => {
                const selected = manager === id;
                return (
                  <Pressable key={id} accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => setManager(id)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 10, borderRadius: metrics.radius.sm, borderWidth: 1, borderColor: selected ? colors.accentBorder : colors.border, backgroundColor: selected ? colors.accentSoft : colors.bgRaised }}>
                    {selected ? <Star size={13} color={colors.stAttention} fill={colors.stAttention} /> : null}
                    <Txt variant="small" weight="medium" color={selected ? colors.accentText : undefined} numberOfLines={1}>{nameOf(id)}</Txt>
                  </Pressable>
                );
              })}
            </View>
          </View>
        ) : null}
        <Pressable accessibilityRole="button" onPress={()=>setSheet('workflow')} style={{flexDirection:'row',alignItems:'center',paddingHorizontal:16,minHeight:52,gap:8}}>
          <Txt weight="semibold">{$t('流程模板')}</Txt>
          <Txt tone="secondary" numberOfLines={1} style={{flex:1,textAlign:'right'}}>{catalog.workflowTemplates.find(t=>t.id===workflow)?.name || (knownWorkflow?$t('默认协作'):$t('{0}（已删除，请重新选择）',[existing?.workflowSnapshot?.name || $t('原流程模板')]))}</Txt>
          <ChevronDown size={16} color={colors.textSecondary}/>
        </Pressable>
      </ScrollView>
      {sheet && <Modal transparent animationType="slide" visible onRequestClose={dismiss}>
        <KeyboardAvoidingView behavior="padding" style={{flex:1,justifyContent:'flex-end'}}>
          <Pressable accessibilityLabel={$t('关闭')} onPress={dismiss} style={{position:'absolute',inset:0,backgroundColor:'rgba(0,0,0,0.32)'}}/>
          <View style={{maxHeight:'75%',backgroundColor:colors.bgCanvas,borderTopLeftRadius:20,borderTopRightRadius:20,paddingBottom:28}}>
            <View style={{flexDirection:'row',alignItems:'center',justifyContent:'space-between',padding:16}}>
              <Txt variant="titleSm" weight="semibold">{sheet==='members'?$t('任务成员')+' · '+members.length:$t('流程模板')}</Txt>
              <Button size="sm" label={sheet==='members'?$t('确认'):$t('关闭')} onPress={dismiss}/>
            </View>
            {sheet==='members' ? <>
        <View style={{ marginHorizontal: 16, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, borderRadius: metrics.radius.md, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.bgInput }}>
          <Search size={16} color={colors.textTertiary} />
          <TextField value={query} onChangeText={setQuery} placeholder={$t('添加团队或数字员工')} style={{ flex: 1, borderWidth: 0, paddingHorizontal: 0 }} accessibilityLabel={$t('搜索团队或数字员工')} />
        </View>
              <FlatList
                style={{ flexShrink: 1, marginHorizontal: 16, borderRadius: metrics.radius.md, borderWidth: 1, borderColor: colors.border }}
                data={memberOptions}
                keyboardShouldPersistTaps="handled"
                keyExtractor={item => item.id}
                ListEmptyComponent={<View style={{ padding: 12 }}><Txt tone="tertiary">{$t('没有可添加的匹配项')}</Txt></View>}
                renderItem={({ item }) => {
                  if ('missing' in item) return (
                    <ChoiceRow selected onPress={() => toggle(item.id)}>
                      <Txt tone="danger" style={{ flex: 1 }} numberOfLines={1}>{item.name}</Txt>
                      <Tag label={$t('不可用')} tone="outline" />
                    </ChoiceRow>
                  );
                  if ('memberAgentIds' in item) {
                    const ids = expand(item.memberAgentIds);
                    const all = ids.length > 0 && ids.every(id => members.includes(id));
                    return (
                      <ChoiceRow selected={all} onPress={() => toggleTeam(item.memberAgentIds)} disabled={!ids.length}>
                        <GroupAvatar members={ids.map(id => byId.get(id)!)} size={28} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Txt weight="medium" numberOfLines={1}>{item.name}</Txt>
                          <Txt variant="caption" tone="tertiary">{$t('{0} 位员工 · 团队', [ids.length])}</Txt>
                        </View>
                        <Tag label={$t('团队')} tone="violet" />
                      </ChoiceRow>
                    );
                  }
                  return (
                    <ChoiceRow selected={members.includes(item.id)} onPress={() => toggle(item.id)}>
                      <Avatar member={item} size={28} manager={manager === item.id} />
                      <View style={{ flex: 1, minWidth: 0 }}>
                        <Txt weight="medium" numberOfLines={1}>{item.name}</Txt>
                        {item.description ? <Txt variant="caption" tone="tertiary" numberOfLines={1}>{item.description}</Txt> : null}
                      </View>
                    </ChoiceRow>
                  );
                }}
              />
            </> : <ScrollView style={{flexShrink:1}} keyboardShouldPersistTaps="handled">
        <View style={{ marginHorizontal: 16, borderRadius: metrics.radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
          {[{ id: '', name: $t('默认协作') }, ...(!knownWorkflow ? [{ id: workflow, name: $t('{0}（已删除，请重新选择）', [existing?.workflowSnapshot?.name || $t('原流程模板')]) }] : []), ...catalog.workflowTemplates].map((template, index) => (
            <ChoiceRow key={template.id || 'default'} selected={workflow === template.id} onPress={() => {setWorkflow(template.id); dismiss();}}>
              <Txt style={{ flex: 1 }} numberOfLines={1}>{template.name}</Txt>
            </ChoiceRow>
          ))}
        </View>

            </ScrollView>}
          </View>
        </KeyboardAvoidingView>
      </Modal>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12, paddingBottom: 28, backgroundColor: colors.bgSubtle, borderTopWidth: 1, borderTopColor: colors.borderSubtle }}>
        {automation ? (
          <>
            {!existing ? <Button style={{ flexGrow: 1 }} size="lg" label={$t('保存为停用')} loading={saving === 'disabled'} disabled={Boolean(saving)} onPress={() => void submit('disabled')} /> : null}
            <Button style={{ flexGrow: 1 }} size="lg" variant="primary" label={existing ? $t('保存修改') : $t('创建并启用')} loading={saving === 'start'} disabled={Boolean(saving)} onPress={() => void submit('start')} />
          </>
        ) : (
          <>
            <Button style={{ flexGrow: 1 }} size="lg" label={existing ? $t('保存修改') : $t('保存草稿')} loading={saving === 'draft'} disabled={Boolean(saving)} onPress={() => void submit('draft')} />
            <Button style={{ flexGrow: 1 }} size="lg" variant="primary" label={existing ? $t('保存并开始') : $t('创建并开始')} loading={saving === 'start'} disabled={Boolean(saving)} onPress={() => void submit('start')} />
          </>
        )}
      </View>
    </ComposerLayout>
  );
}
