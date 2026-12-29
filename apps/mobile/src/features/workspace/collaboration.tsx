import { encodeMentions, messageMentions, resolveAddresses, type Mention } from '@shared/contracts/addresses.mjs';
import { useQueryClient } from '@tanstack/react-query';
import { useMessageDraft, useWorkspaceDraft, useWorkspaceKey } from '@/api/queries';
import { tasks } from '@shared/contracts/tasks.mjs';
import { validateInput } from '@shared/contracts/validate.mjs';
import { uploadAttachmentIds } from '@/api/attachments';
import type { TaskMessageInput, TaskReplyInput } from '@/api/contracts.generated';
import { Divider } from '@/ui/layout';
// Task collaboration: paged records, inline human clarification forms and a
// composer for ordinary messages. Replies always reference the selected
// question; regular messages never become implicit answers. Attachments use
// the same uploader and local "sending" records are confirmed by request id.
import { router } from 'expo-router';
import { MessagesSquare, SquareTerminal } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Alert, FlatList, View } from 'react-native';

import { clarificationConversationRecords, messageFilePath, partyName, workspaceAgents } from '@shared/console-projections.mjs';
import { useCatalog } from '@/features/catalog';
import { isImageName } from '@/lib/attachments';
import { WorkspaceImage, LocalAttachments, type MessageAttachment, MessageAttachments } from '@/features/messages/attachment';
import { hasMessageReceipt, remainingDraft, remainingAttachments } from '@/features/messages/history';
import { dayLabel, sameDay } from '@/features/messages/day';
import { useMessageList, AgentMessage, DayDivider, HumanMessage, OutgoingMessageFeedback, type OutgoingMessageStatus } from '@/features/messages/views';
import { $t, $tm } from '@/i18n';
import { type LocalAttachment, pickFiles, pickImages } from '@/lib/attachments';
import { useTheme } from '@/theme';
import { Composer, listKeyboardDismissMode } from '@/ui/composer';
import { IconButton } from '@/ui/icon-button';
import { Markdown } from '@/ui/markdown';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';
import { applyReplyReceipt, type ReplyReceipt, type CollaborationRecord, collaborationItems, pendingQuestionRecord, type Question, type useCollaboration, type Workspace } from './data';
import { clarificationBatches, emptyReplyDraft } from './clarification';
import { ClarificationBatchReply, type ClarificationAnswerControl } from './clarification-form';

type Outgoing = { mentions?: Mention[];
  id: string; content: string; createdAt: string; status: OutgoingMessageStatus;
  replyToMessageId: string | null; recipientAgentIds: string[]; recipientName?: string; attachments: LocalAttachment[];
};
const requestId = () => 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);

export function Collaboration({ workspace, collaboration, header, onOpenConsole, onSent }: {
  collaboration: ReturnType<typeof useCollaboration>;
  workspace: Workspace; header?: React.ReactNode; onOpenConsole: (agentId: string, traceId: string) => void; onSent: () => void;
}) {
  const { colors } = useTheme();
  const client = useClient();
  const cache = useQueryClient();
  const scope = useWorkspaceKey();
  const toast = useToast();
  const catalog = useCatalog();
  const { run } = workspace;
  const savedRecords = collaborationItems(collaboration.data?.pages);
  const records = clarificationConversationRecords(savedRecords);
  const questionById = new Map(savedRecords.map((item) => [item.id, item]));
  const [draft, setDraft, mentions] = useMessageDraft('run', run.id);
  const [attachments, setAttachments] = useWorkspaceDraft<LocalAttachment[]>('run',run.id,'attachments',[]);
  const [outbox, setOutbox] = useWorkspaceDraft<Outgoing[]>('run',run.id,'outbox',[]);
  const [sending, setSending] = useState(false);
  const sendInProgress = useRef(false);
  const [acknowledgedReplies, setAcknowledgedReplies] = useState<string[]>([]);
  const questions = (workspace.pendingQuestions || []).filter((item) => item.recipient?.type === 'human' && !acknowledgedReplies.includes(item.id));

  const [batchSubmitting, setBatchSubmitting] = useState(false);
  const batchReplying = useRef(false);

  const batches = clarificationBatches(questions);
  const batchByKey = new Map(batches.map(batch => [batch[0].traceId || batch[0].id, batch]));
  const collapsedQuestions = new Set(batches.flatMap(batch => batch.slice(1).map(question => question.id)));
  const agents = workspaceAgents(workspace, catalog.data?.agents || []) as Array<{ id: string; name: string; color?: string; sourceAgentId?: string }>;
  const blocked = Boolean(run.task.archivedAt || run.status === 'failed');
  const list = useRef<FlatList>(null);
  const history = useMessageList(collaboration);

  function clearSubmitted(entry: Outgoing) {
    setDraft(current => remainingDraft(current, entry.content));
    if (entry.attachments.length) setAttachments(current => remainingAttachments(current, entry.attachments));
  }

  // Confirmed records replace local entries with the same clientRequestId.
  const confirmed = new Set(savedRecords.map((item) => item.clientRequestId).filter(Boolean));
  const pending = outbox.filter((item) => !confirmed.has(item.id));
  useEffect(() => {
    if (pending.length !== outbox.length) {
      for (const entry of outbox) if (confirmed.has(entry.id) && entry.status === 'unconfirmed' && !entry.replyToMessageId) clearSubmitted(entry);
      setOutbox(current => current.filter(entry => !confirmed.has(entry.id)));
    }
  }, [pending.length, outbox.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function attach(kind: 'file' | 'image') {
    try {
      const picked = kind === 'file' ? await pickFiles() : await pickImages();
      setAttachments((current) => [...current, ...picked]);
    } catch {
      toast($t('发送失败'), true);
    }
  }

  // Submit a message or a precise reply with the original request ID on retry.
  async function send(retry?: Outgoing) {
    if (sendInProgress.current) return;
    const content = retry?.content ?? draft;
    const files = retry?.attachments ?? attachments;
    if (!content.trim() && !files.length) return;
    const reply = retry?.replyToMessageId || null;
    if (!reply && questions.length) { toast($t('请在对应问题卡片内填写答复；普通消息不会作为澄清回答。'), true); return; }
    const parsed: {ids:string[];issue?:string} = retry ? {ids:[]} : resolveAddresses(content,agents,mentions);
    if (parsed.issue) {toast($t('请核对 @ 的成员，或从列表中选择。'),true);return;}
    const targets = agents.filter(agent=>parsed.ids.includes(agent.id));
    const entry: Outgoing = retry ? { ...retry, status: 'sending' } : {
      id: requestId(), content, createdAt: new Date().toISOString(), status: 'sending', replyToMessageId: reply,
      mentions, recipientAgentIds: targets.map(agent => agent.id), recipientName: targets.map(agent => agent.name).join("、") || run.manager?.name, attachments: files,
    };
    sendInProgress.current = true;
    setOutbox((current) => [...current.filter((item) => item.id !== entry.id), entry]);
    if (!retry) { setDraft(''); setAttachments([]); }
    list.current?.scrollToOffset({ offset: 0, animated: false });
    setSending(true);
    try {
      const base = `/api/runs/${encodeURIComponent(run.id)}`;
      const message = {
        clientRequestId: entry.id, content: encodeMentions(entry.content,entry.mentions),
        attachmentIds: await uploadAttachmentIds(client, base + '/attachments', entry.attachments),
      } satisfies TaskMessageInput;
      const input = entry.replyToMessageId
        ? { ...message, replyToMessageId: entry.replyToMessageId } satisfies TaskReplyInput
        : { ...message, ...(entry.recipientAgentIds.length > 0 && { recipientAgentIds: entry.recipientAgentIds }) } satisfies TaskMessageInput;
      const issue = validateInput(input, (entry.replyToMessageId ? tasks.reply : tasks.message).body);
      if (issue) throw new Error($tm(issue.message));
      const result = await client.post<{ interactionOnly?: boolean; resumed?: boolean }>(base + '/messages', input);
      if (!reply) clearSubmitted(entry);
      setOutbox((current) => current.map((item) => item.id === entry.id ? { ...item, status: 'accepted' } : item));
      toast(result.interactionOnly ? $t('消息已发送') : result.resumed ? $t('消息已发送，任务已继续') : $t('消息已入队，不打断正在执行的成员'));
      if (reply) setAcknowledgedReplies((current) => [...current, reply]);
    } catch {
      // The server can commit before the transport loses its response.
      const saved = await collaboration.refetch();
      if (!reply) clearSubmitted(entry);
      if (hasMessageReceipt(saved.data?.pages, entry.id)) {
        onSent();
      } else {
        setOutbox(current => current.map(item => item.id === entry.id ? { ...item, status: 'unconfirmed' } : item));
        toast($t('发送失败'), true);
      }
      return;
    } finally {
      sendInProgress.current = false;
      setSending(false);
    }
    void collaboration.refetch();
    onSent();
  }

  async function replyToBatch(question: Question, batch: Question[], controls: ReadonlyMap<string, ClarificationAnswerControl>) {
    if (batchReplying.current) return;
    const entries = batch.map(q => controls.get(q.id)!);
    if (entries.some(entry => !entry)) return;
    const first = entries[0], id = batch[0].id;
    const signature = JSON.stringify(entries.map(({text,draft}) => [text.trim(),draft.selectedIndices,draft.attachments.map(file=>file.key)]));
    const attempt = first.draft.attempt?.signature === signature ? first.draft.attempt : {id:requestId(),signature};
    batchReplying.current = true;
    setBatchSubmitting(true);
    first.update({...first.draft,attempt,error:undefined});
    try {
      const base = `/api/runs/${encodeURIComponent(run.id)}`;
      const attachmentIds: string[] = [];
      const answers = [];
      for (const {text,draft} of entries) {
        const ids = await uploadAttachmentIds(client,base+'/attachments',draft.attachments);
        answers.push({content:text.trim(),selectedIndices:draft.selectedIndices,
          ...(entries.length > 1 && ids.length ? {attachmentIndices:ids.map((_,i)=>attachmentIds.length+i)} : {})});
        attachmentIds.push(...ids);
      }
      const input: TaskReplyInput = {replyToMessageId:id,clientRequestId:attempt.id,attachmentIds,
        ...(answers.length > 1 ? {answers} : {content:answers[0].content,...(answers[0].selectedIndices.length ? {selectedIndices:answers[0].selectedIndices} : {})})};
      const issue = validateInput(input,tasks.reply.body);
      if (issue) throw new Error($tm(issue.message));
      const receipt = await client.post<ReplyReceipt>(base+'/messages',input);
      applyReplyReceipt(cache, scope, run, question, receipt);
      for (const entry of entries) { entry.clearText(); entry.update(emptyReplyDraft); }
      toast($t('答复已保存'));
      void collaboration.refetch();
      onSent();
    } catch {
      first.update({...first.draft,attempt,error:$t('发送失败')});
    } finally {
      batchReplying.current = false;
      setBatchSubmitting(false);
    }
  }

  function restore(entry: Outgoing) {
    if (draft && draft !== entry.content) { toast($t('输入框已有新草稿，请先保存或清空，再恢复这条消息。'), true); return; }
    if (entry.replyToMessageId) { toast($t('请在对应问题卡片内填写答复；普通消息不会作为澄清回答。'), true); return; }
    setDraft(entry.content,entry.mentions);
    setAttachments(entry.attachments);
    setOutbox((current) => current.filter((item) => item.id !== entry.id));
  }

  function renderImage(href: string) {
    const path = messageFilePath(href, run.task.workspacePath || run.workspacePath, { runId: run.id });
    return path && isImageName(path) ? <WorkspaceImage runId={run.id} path={path} /> : null;
  }

  const senderOf = (item: CollaborationRecord) =>
    (item.senderId && (run.participants?.find((agent) => agent.id === item.senderId || agent.sourceAgentId === item.senderId) || agents.find((agent) => agent.id === item.senderId))) || { name: item.from, id: item.senderId };

  type Row = { kind: 'record'; item: CollaborationRecord; batch?: Question[] } | { kind: 'outgoing'; item: Outgoing };
  const rows: Row[] = [];
  const insertedBatches = new Set<string>();
  for (const item of records) {
    const key = item.clarificationBatchId || item.traceId || item.id;
    const batch = item.interactionKind === 'question' ? batchByKey.get(key) : undefined;
    if (batch) {
      if (!insertedBatches.has(key)) rows.push({ kind: 'record', item, batch });
      insertedBatches.add(key);
      continue;
    }
    if (!collapsedQuestions.has(item.id)) rows.push({ kind: 'record', item });
  }
  for (const question of questions) {
    if (collapsedQuestions.has(question.id) || savedRecords.some(record => record.id === question.id)) continue;
    rows.push({ kind: 'record', item: pendingQuestionRecord(question), batch: batchByKey.get(question.traceId || question.id) });
  }
  rows.push(...pending.map((item) => ({ kind: 'outgoing' as const, item })));
  rows.reverse();
  const timeOf = (row: Row) => (row.kind === 'record' ? row.item.timestamp : row.item.createdAt);

  function renderRow({ item: row, index }: { item: Row; index: number }) {
    const older = rows[index + 1];
    const divider = !older || !sameDay(timeOf(older), timeOf(row)) ? <DayDivider label={dayLabel(timeOf(row))} /> : null;
    if (row.kind === 'outgoing') {
      const entry = row.item;
      return (
        <View>
          {divider}
          <HumanMessage testID={entry.id} name={$t('你')} kind={entry.replyToMessageId ? $t('回复') : $t('消息')} to={entry.recipientName} time={entry.createdAt} footer={
            <OutgoingMessageFeedback status={entry.status} failureLabel={$t('发送失败')} sending={sending} onRestore={() => restore(entry)} onRetry={() => void send(entry)} />
          }>
            {entry.content ? <Markdown renderImage={renderImage} size="body" content={entry.content} mentions={entry.mentions?.map(tag=>tag.name)} /> : null}
            <LocalAttachments items={entry.attachments} />
          </HumanMessage>
        </View>
      );
    }
    const item = row.item;
    const trace = item.traceId || item.executionTraceId;
    const consoleLink = trace && item.senderType !== 'human' && item.senderId ? (
      <IconButton icon={SquareTerminal} label={$t('本轮控制台')} tone="neutral" size={30} onPress={() => onOpenConsole(item.senderId as string, trace)} />
    ) : null;
    if (item.senderType === 'human') {
      return (
        <View>
          {divider}
          <HumanMessage name={partyName(item.senderType, item.from) + (item.sequence ? ` #${item.sequence}` : '')}
            kind={item.replyToSequence || questionById.get(item.replyToMessageId || '')?.sequence
              ? $t('回复 #{0}', [item.replyToSequence || questionById.get(item.replyToMessageId || '')?.sequence]) : $tm(item.title)}
            to={item.to ? partyName(item.recipientType || 'agent', item.to) : null} time={item.timestamp}>
            {item.clarificationAnswers ? (
              <View style={{ gap: 10 }}>{item.clarificationAnswers.map((answer, index) => (
                <View key={answer.id} style={{ gap: 3 }}>
                  {answer.question ? <Txt variant="small" tone="secondary">{index + 1}. {answer.question}</Txt> : null}
                  <Markdown renderImage={renderImage} size="body" content={answer.content} mentions={messageMentions(answer.content,agents)} />
                  <MessageAttachments items={answer.attachments as MessageAttachment[]} scope="runs" ownerId={run.id} />
                </View>
              ))}</View>
            ) : (
              <>
                <Markdown renderImage={renderImage} size="body" content={item.content} mentions={messageMentions(item.content,agents)} />
                <MessageAttachments items={item.attachments as MessageAttachment[]} scope="runs" ownerId={run.id} />
              </>
            )}
          </HumanMessage>
        </View>
      );
    }
    const pending = questions.find((question) => question.id === item.replyId) ||
      (item.clarification ? { id: item.id, content: item.content, createdAt: item.timestamp, sequence: item.sequence,
        sender: { type: item.senderType, id: item.senderId || '', name: item.from },
        recipient: { type: item.recipientType || 'human', id: 'human', name: item.to || $t('你') },
        clarification: item.clarification } : null);
    const parent = row.batch?.[0] || pending;
    const batch = parent?.clarification?.questions?.map(({question,...clarification},i) => ({
      ...parent, id:i ? parent.id+':'+i : parent.id, sequence:undefined, content:question, clarification,
    })) || row.batch || (pending ? [pending] : []);
    const canReply = Boolean(batch.length && (row.batch || item.canReply) && !acknowledgedReplies.includes(item.replyId));
    return (
      <View>
        {divider}
        <AgentMessage sender={senderOf(item)} name={partyName(item.senderType, item.from) + (item.sequence ? ` #${item.sequence}` : '')} kind={$tm(item.title)}
          to={item.to ? partyName(item.recipientType || 'agent', item.to) : null} time={item.timestamp} status={canReply ? undefined : item.status}
          accessory={consoleLink}>
          {!canReply ? item.clarificationQuestions ? (
            <View style={{ gap: 8 }}>{item.clarificationQuestions.map((question, index) => (
              <View key={question.id} style={{ flexDirection: 'row', gap: 6 }}>
                <Txt weight="medium">{index + 1}.</Txt>
                <View style={{ flex: 1 }}><Markdown renderImage={renderImage} size="body" content={question.content} mentions={messageMentions(question.content,agents)} /></View>
              </View>
            ))}</View>
          ) : <Markdown renderImage={renderImage} size="body" content={item.content} mentions={messageMentions(item.content,agents)} /> : null}
          {!canReply ? <MessageAttachments items={item.attachments as MessageAttachment[]} scope="runs" ownerId={run.id} /> : null}
          {item.reason ? <Txt variant="small" tone="secondary">{$tm(item.reason)}</Txt> : null}
          {canReply ? <ClarificationBatchReply questions={batch} disabled={blocked} submitting={batchSubmitting}
            onSubmit={controls => parent && void replyToBatch(parent, batch, controls)} /> : null}
        </AgentMessage>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      {collaboration.isPending && !rows.length ? (
        <View style={{ flex: 1 }}><LoadingState rows={5} label={$t('正在读取协作记录…')} /></View>
      ) : <FlatList
        ItemSeparatorComponent={Divider}
        ref={list}
        data={rows}
        keyExtractor={(row) => row.kind + ':' + row.item.id}
        renderItem={renderRow}
        keyboardDismissMode={listKeyboardDismissMode}
        keyboardShouldPersistTaps="handled"
        {...history}
        ListFooterComponent={
          <View>
            {header}
            {collaboration.hasNextPage || collaboration.isFetchingNextPage ? (
              <View accessibilityRole="text" style={{ alignItems: 'center', paddingVertical: 10 }}>
                <Txt variant="small" tone="tertiary">{collaboration.isFetchingNextPage ? $t('正在加载更早记录…') : $t('上滑加载更早协作记录')}</Txt>
              </View>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          collaboration.error ? <ErrorState message={collaboration.error.message} onRetry={() => void collaboration.refetch()} />
              : <EmptyState icon={MessagesSquare} title={$t('暂无协作消息')} description={$t('角色之间的沟通会按时间出现在这里；执行细节请查看控制台。')} />
        }
        contentContainerStyle={{ paddingTop: 12, backgroundColor: colors.bgCanvas }}
      />}
      <Composer
        mentions={mentions}
        value={draft}
        onChange={setDraft}
        onSend={() => void send()}
        sending={sending}
        disabled={blocked || questions.length > 0}
        placeholder={questions.length ? $t('请先回答上方待答问题…') : undefined}
        mentionables={blocked || questions.length ? [] : agents}
        attachments={attachments}
        onAttach={(kind) => void attach(kind)}
        onRemoveAttachment={(key) => setAttachments((current) => current.filter((item) => item.key !== key))}
      />
    </View>
  );
}

/** Confirm a destructive or state-changing command with the system dialog. */
export function confirm(title: string, message: string, action: string, onConfirm: () => void, destructive = false) {
  Alert.alert(title, message, [
    { text: $t('取消'), style: 'cancel' },
    { text: action, style: destructive ? 'destructive' : 'default', onPress: onConfirm },
  ]);
}

export const openConsole = (taskId: string, runId: string, agentId: string, traceId?: string) =>
  router.push({ pathname: '/task/console', params: { taskId, runId, agentId, ...(traceId ? { traceId } : {}) } });
