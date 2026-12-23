import { resolveAddresses } from '@shared/contracts/addresses.mjs';
import { statusLabel } from '@/ui/status';
import { useMessageDraft, useWorkspaceDraft } from '@/api/queries';
import { communications } from '@shared/contracts/communications.mjs';
import { validateInput } from '@shared/contracts/validate.mjs';
import { uploadAttachmentIds } from '@/api/attachments';
import type { ChatMessageInput, ChatReadInput, ChatRetryInput } from '@/api/contracts.generated';
import { Divider } from '@/ui/layout';
import { headerRightOptions, useContentTopInset } from '@/ui/header';
// One conversation: messages (agents left, you right), "正在回复…", failed replies
// with retry/console, read receipts, @mentions in groups and attachments.
import { useQueryClient } from '@tanstack/react-query';
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { Ellipsis, MessageSquare, RotateCcw, SquareTerminal } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { FlatList, View } from 'react-native';

import { useWorkspaceKey } from '@/api/queries';
import { type ChatMessage, chatMessages, useConversation } from '@/features/chats/model';
import { LocalAttachments, MessageAttachments } from '@/features/messages/attachment';
import { dayLabel, sameDay } from '@/features/messages/day';
import { AgentMessage, CollapsibleBody, DayDivider, HumanMessage, OutgoingMessageFeedback, type OutgoingMessageStatus } from '@/features/messages/views';
import { $t, $tm, useLocale } from '@/i18n';
import { type LocalAttachment, pickFiles, pickImages } from '@/lib/attachments';
import { useTheme } from '@/theme';
import { Avatar } from '@/ui/avatar';
import { Composer, ComposerLayout, listKeyboardDismissMode } from '@/ui/composer';
import { IconButton } from '@/ui/icon-button';
import { EmptyState, ErrorState, LoadingState } from '@/ui/states';
import { Txt } from '@/ui/text';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';

type Outgoing = { audienceRevision?:string; id: string; content: string; createdAt: string; status: OutgoingMessageStatus; error?: string; attachments: LocalAttachment[]; mentionAgentIds: string[] };
const requestId = () => 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 12);

export default function Conversation() {
  useLocale();
  const { chatId } = useLocalSearchParams<{ chatId: string }>();
  const { colors } = useTheme();
  const client = useClient();
  const toast = useToast();
  const scope = useWorkspaceKey();
  const queryClient = useQueryClient();
  const topInset = useContentTopInset();
  const conversation = useConversation(chatId);
  const first = conversation.data?.pages[0];
  const chat = first?.conversation;
  const messages = chatMessages(conversation.data?.pages);
  const pages = conversation.data?.pages || [];
  const deliveries = [...new Map([...pages].reverse().flatMap(page => (page.deliveries || []).map(item => [item.id, item] as const))).values()];
  const [draft, setDraft] = useMessageDraft('chat', chatId);
  const [attachments, setAttachments] = useWorkspaceDraft<LocalAttachment[]>('chat',chatId,'attachments',[]);
  const [outbox, setOutbox] = useWorkspaceDraft<Outgoing[]>('chat',chatId,'outbox',[]);
  const [sending, setSending] = useState(false);
  const sendInProgress = useRef(false);
  const list = useRef<FlatList>(null);
  const following = useRef(true);
  const lastRead = useRef<string | null>(null);
  const group = chat?.kind === 'group';
  const members = chat?.members || [];
  const confirmed = new Set(messages.map((message) => message.clientRequestId).filter(Boolean));
  const pending = outbox.filter((entry) => !confirmed.has(entry.id));
  const latest = messages.at(-1);

  useEffect(() => {
    if (pending.length !== outbox.length) setOutbox(pending);
  }, [pending.length, outbox.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Read receipt for the newest visible message.
  useEffect(() => {
    if (!latest || !chat?.unreadCount || lastRead.current === latest.id) return;
    lastRead.current = latest.id;
    client.post(`/api/communications/${encodeURIComponent(chatId)}/read`, { messageId: latest.id } satisfies ChatReadInput)
      .then(() => queryClient.invalidateQueries({ queryKey: [...scope, 'chats'] }))
      .catch(() => { lastRead.current = null; });
  }, [latest?.id, chat?.unreadCount]); // eslint-disable-line react-hooks/exhaustive-deps

  async function attach(kind: 'file' | 'image') {
    try { const picked = kind === 'file' ? await pickFiles() : await pickImages(); setAttachments((current) => [...current, ...picked]); }
    catch (error) { toast((error as Error).message, true); }
  }

  // Keep the draft editable on a content error and reuse uploaded IDs on retry.
  async function send(retry?: Outgoing) {
    if (sendInProgress.current) return;
    const content = retry?.content ?? draft;
    const files = retry?.attachments ?? attachments;
    if (!content.trim() && !files.length) return;
    const contentSchema = communications.message.body.properties.content;
    const issue = validateInput(content, contentSchema);
    if (issue) {
      toast(issue.rule === 'maxLength' ? $t('消息最多 {0} 字符。', [contentSchema.maxLength]) : $tm(issue.message), true);
      return;
    }
    const parsed = group && !retry ? resolveAddresses(content,members) : {ids:[],issue:null};
    if (parsed.issue) {toast($t('请核对 @ 的成员，或从列表中选择。'),true);return;}
    const entry: Outgoing = retry ? { ...retry, status: 'sending', error: undefined } : {
      id: requestId(), content, createdAt: new Date().toISOString(), status: 'sending', attachments: files,
      mentionAgentIds:parsed.ids, audienceRevision:chat?.audienceRevision,
    };
    sendInProgress.current = true;
    setOutbox((current) => [...current.filter((item) => item.id !== entry.id), entry]);
    if (!retry) { setDraft(''); setAttachments([]); }
    following.current = true;
    setSending(true);
    try {
      const base = `/api/communications/${encodeURIComponent(chatId)}`;
      const input: ChatMessageInput = {
        content: entry.content, ...(entry.audienceRevision && {audienceRevision:entry.audienceRevision}), mentionAgentIds: entry.mentionAgentIds, clientRequestId: entry.id,
        attachmentIds: await uploadAttachmentIds(client, base + '/attachments', entry.attachments),
      };
      const issue = validateInput(input, communications.message.body);
      if (issue) throw new Error($tm(issue.message));
      await client.post(base + '/messages', input);
      setOutbox((current) => current.map((item) => item.id === entry.id ? { ...item, status: 'accepted' } : item));
    } catch (error) {
      setOutbox((current) => current.map((item) => (item.id === entry.id ? { ...item, status: 'unconfirmed', error: (error as Error).message } : item)));
      toast((error as Error).message, true);
      return;
    } finally {
      sendInProgress.current = false;
      setSending(false);
    }
    void conversation.refetch();
  }

  function restore(entry: Outgoing) {
    if (draft && draft !== entry.content) { toast($t('输入框已有新草稿，请先保存或清空，再恢复这条消息。'), true); return; }
    setDraft(entry.content);
    setAttachments(entry.attachments);
    setOutbox((current) => current.filter((item) => item.id !== entry.id));
  }

  async function retryDelivery(deliveryId: string) {
    try { await client.post(`/api/communications/${encodeURIComponent(chatId)}/deliveries/${encodeURIComponent(deliveryId)}/retry`, {} satisfies ChatRetryInput); await conversation.refetch(); }
    catch (error) { toast((error as Error).message, true); }
  }

  type Row = { kind: 'message'; item: ChatMessage } | { kind: 'outgoing'; item: Outgoing };
  const rows: Row[] = [...messages.map((item) => ({ kind: 'message' as const, item })), ...pending.map((item) => ({ kind: 'outgoing' as const, item }))];
  const timeOf = (row: Row) => row.item.createdAt;
  const mentionNames = members.map((member) => member.name);

  function renderRow({ item: row, index }: { item: Row; index: number }) {
    const divider = !index || !sameDay(timeOf(rows[index - 1]), timeOf(row)) ? <DayDivider label={dayLabel(timeOf(row))} /> : null;
    if (row.kind === 'outgoing') {
      const entry = row.item;
      return (
        <View>
          {divider}
          <HumanMessage testID={entry.id} name={$t('你')} time={entry.createdAt} footer={
            <OutgoingMessageFeedback status={entry.status} error={entry.error} sending={sending} onRestore={() => restore(entry)} onRetry={() => void send(entry)} />
          }>
            {entry.content ? <CollapsibleBody content={entry.content} mentions={mentionNames} /> : null}
            <LocalAttachments items={entry.attachments} />
          </HumanMessage>
        </View>
      );
    }
    const message = row.item;
    const failed = deliveries.filter((delivery) => delivery.messageId === message.id && delivery.status === 'failed');
    const recovery = failed.map((delivery) => (
      <View key={delivery.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <Txt variant="small" tone="danger">{$t('{0} 回复失败', [members.find((member) => member.id === delivery.agentId)?.name || $t('员工')])}</Txt>
        <IconButton icon={RotateCcw} label={$t('重试')} tone="danger" tinted size={30} onPress={() => void retryDelivery(delivery.id)} />
        <IconButton icon={SquareTerminal} label={$t('控制台')} tone="neutral" size={30} onPress={() => router.push({ pathname: '/chat/console', params: { chatId, agentId: delivery.agentId } })} />
      </View>
    ));
    for (const delivery of deliveries) {
      if (delivery.messageId !== message.id || !delivery.autoRetry) continue;
      const member = members.find(member => member.id === delivery.agentId)?.name || $t("员工");
      recovery.push(<Txt key={delivery.id} variant="small" tone="secondary">{$t("{0} 等待自动重试（{1}/{2}）", [member, delivery.autoRetry.attempt, delivery.autoRetry.limit])}</Txt>);
    }
    if (group) {
      const linked = chat?.linkedTasks?.find(item=>item.messageId===message.id);
      const action = message.action && {ask:'咨询',answer:'答复',delegate:'派工',report:'汇报',tell:'告知',reply:''}[message.action];
      if (linked || action || message.limitReached) recovery.push(<View key="actions" style={{gap:5}}>
        {action ? <Txt variant="small" tone="secondary">{$t(action)}</Txt> : null}
        {message.limitReached ? <Txt variant="small">{$t('接力已达上限，请发送新消息继续。')}</Txt>:null}
        {linked ? <View><Txt accessibilityRole="button" onPress={()=>router.push({pathname:'/task/[taskId]',params:{taskId:linked.id}})}>{linked.title} · {statusLabel(linked.status)}</Txt>
          <Txt variant="small" tone="secondary">{linked.summary || linked.questions?.join('\n')}</Txt></View> : null}
      </View>);
    }
    const ordinal = message.sequence ? ` #${message.sequence}` : '';
    if (message.sender.type === 'human') {
      return (
        <View>
          {divider}
          <HumanMessage testID={message.id} name={$t('你') + ordinal} time={message.createdAt} footer={recovery.length ? <View style={{ gap: 6, alignItems: 'flex-end' }}>{recovery}</View> : null}>
            <CollapsibleBody content={message.content} mentions={mentionNames} />
            <MessageAttachments items={message.attachments} scope="communications" ownerId={chatId} />
          </HumanMessage>
        </View>
      );
    }
    const member = members.find((item) => item.id === message.sender.id) || message.sender;
    return (
      <View>
        {divider}
        <AgentMessage sender={member} name={message.sender.name + ordinal} time={message.createdAt}>
          <CollapsibleBody content={message.content} mentions={mentionNames} />
          <MessageAttachments items={message.attachments} scope="communications" ownerId={chatId} />
        </AgentMessage>
        {recovery}
      </View>
    );
  }

  const running = members.filter((member) => member.running);
  const screen = <Stack.Screen options={{ title: chat?.name || $t('沟通'), ...headerRightOptions(<IconButton icon={Ellipsis} label={$t('会话信息')} disabled={!chat} onPress={() => router.push({ pathname: '/chat/info', params: { chatId } })} />) }} />;
  if (conversation.isPending) return <>{screen}<LoadingState screen label={$t('正在读取聊天记录…')} /></>;
  if (conversation.error && !first) return <>{screen}<ErrorState message={conversation.error.message} onRetry={() => void conversation.refetch()} /></>;

  return (
    <ComposerLayout style={{ flex: 1, backgroundColor: colors.bgCanvas, paddingTop: topInset }}>
      {screen}
      <FlatList
        ItemSeparatorComponent={Divider}
        ref={list}
        data={rows}
        keyExtractor={(row) => row.kind + ':' + row.item.id}
        renderItem={renderRow}
        initialNumToRender={80}
        keyboardDismissMode={listKeyboardDismissMode}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => { if (following.current) requestAnimationFrame(() => list.current?.scrollToEnd({ animated: false })); }}
        onLayout={() => { if (following.current) list.current?.scrollToEnd({ animated: false }); }}
        onScroll={({ nativeEvent }) => { following.current = nativeEvent.contentSize.height - nativeEvent.contentOffset.y - nativeEvent.layoutMeasurement.height < 64; }}
        scrollEventThrottle={64}
        onStartReachedThreshold={0.3}
        onStartReached={() => { if (conversation.hasNextPage && !conversation.isFetchingNextPage) { following.current = false; void conversation.fetchNextPage(); } }}
        ListHeaderComponent={conversation.hasNextPage || conversation.isFetchingNextPage ? (
          <View accessibilityRole="text" style={{ alignItems: 'center', paddingVertical: 10 }}>
            <Txt variant="small" tone="tertiary">{conversation.isFetchingNextPage ? $t('正在加载更早消息…') : $t('上滑加载更早消息')}</Txt>
          </View>
        ) : undefined}
        ListFooterComponent={running.length ? (
          <View style={{ paddingHorizontal: 16, paddingVertical: 8 }}>
            {running.map(member => (
              <View key={member.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Avatar member={member} size={22} live />
                <Txt variant="small" tone="secondary" numberOfLines={1} style={{flex: 1}}>{$t('{0}正在回复…', [member.name])}</Txt>
                <IconButton icon={SquareTerminal} label={$t('查看 {0} 的控制台', [member.name])} tone="neutral"
                  onPress={() => router.push({pathname: '/chat/console', params: {chatId, agentId: member.id}})} />
              </View>
            ))}
          </View>
        ) : undefined}
        ListEmptyComponent={<EmptyState icon={MessageSquare} title={$t('从一句话开始沟通。消息将持续保留。')} />}
      />
      <Composer
        value={draft}
        onChange={setDraft}
        onSend={() => void send()}
        sending={sending}
        placeholder={group ? $t('输入消息，@ 指定成员回复…') : $t('输入消息…')}
        attachments={attachments}
        onAttach={(kind) => void attach(kind)}
        onRemoveAttachment={(key) => setAttachments((current) => current.filter((item) => item.key !== key))}
        mentionables={group ? members : []}
      />
    </ComposerLayout>
  );
}
