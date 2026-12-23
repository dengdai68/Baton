import { useConversation, chatMessages } from '@/features/chats/model';
import { compactLeadingOptions } from '@/ui/header';
// New task, edit a draft (?taskId=), or new/edit an automation (?automation=1&id=).
import { router, Stack, useLocalSearchParams } from 'expo-router';
import { X } from 'lucide-react-native';
import { View } from 'react-native';

import { useAutomation } from '@/features/automations/model';
import { startTask } from '@/features/tasks/actions';
import { TaskForm, type TaskSource } from '@/features/tasks/task-form';
import { useTaskDetail } from '@/features/workspace/data';
import { $t } from '@/i18n';
import { Button } from '@/ui/button';
import { ErrorState, LoadingState, Notice } from '@/ui/states';
import { useToast } from '@/ui/toast';
import { useClient } from '@/workspace/session';

function EditDraft({ taskId }: { taskId: string }) {
  const client = useClient();
  const toast = useToast();
  const task = useTaskDetail(taskId);
  if (task.isPending) return <LoadingState screen />;
  if (task.error) return <ErrorState message={task.error.message} onRetry={() => void task.refetch()} />;
  const draft = task.data;
  if (draft.kind !== 'manual' || draft.status !== 'backlog' || draft.runs?.length)
    return <View style={{ padding: 16, gap: 12 }}><Notice tone="attention" text={$t('此任务已启动，不能编辑草稿。')} /><Button label={$t('关闭')} onPress={() => router.back()} /></View>;
  return <TaskForm existing={draft as unknown as TaskSource} onStart={(id) => startTask(client, id, toast)} />;
}

function EditAutomation({ automationId }: { automationId: string }) {
  const automation = useAutomation(automationId);
  if (automation.isPending) return <LoadingState screen />;
  if (automation.error) return <ErrorState message={automation.error.message} onRetry={() => void automation.refetch()} />;
  return <TaskForm automation existing={automation.data as unknown as TaskSource} />;
}

function FromChat({chatId,messageId}:{chatId:string;messageId:string}) {
  const conversation=useConversation(chatId), client=useClient(), toast=useToast();
  const message=chatMessages(conversation.data?.pages).find(row=>row.id===messageId);
  if (conversation.isPending) return <LoadingState screen/>;
  if (!message) return <ErrorState message={$t('未找到来源消息')} onRetry={()=>void conversation.refetch()}/>;
  return <TaskForm fromChat={{source:{conversationId:chatId,messageId},content:message.content,
    members:conversation.data?.pages[0]?.conversation.members.map(m=>m.id)||[]}} onStart={id=>startTask(client,id,toast)}/>;
}

export default function ComposeTask() {
  const { chatId,messageId,taskId, teamId, projectId, automation, id } = useLocalSearchParams<{ chatId?:string;messageId?:string;taskId?: string; teamId?: string; projectId?: string; automation?: string; id?: string }>();
  const isAutomation = automation === '1';
  const client = useClient();
  const toast = useToast();
  const title = taskId ? $t('编辑任务草稿') : isAutomation ? (id ? $t('编辑自动化') : $t('新建自动化')) : $t('新建任务');
  return (
    <>
      <Stack.Screen options={{ title, ...compactLeadingOptions(X, $t('取消')) }} />
      {chatId && messageId && !isAutomation ? <FromChat chatId={chatId} messageId={messageId}/> : isAutomation && id ? <EditAutomation automationId={id} /> : taskId ? <EditDraft taskId={taskId} /> : (
        <TaskForm automation={isAutomation} presetTeamId={teamId} presetProjectId={projectId} onStart={(id) => startTask(client, id, toast)} />
      )}
    </>
  );
}
