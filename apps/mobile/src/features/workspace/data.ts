// Task workspace data: the task, its Run read model (compact), paged
// collaboration records and live refresh from the Run's event stream.
import { collaborationRecords, workspaceAgents } from '@shared/console-projections.mjs';
import { type InfiniteData, type QueryClient, type QueryKey, useInfiniteQuery, useQuery } from '@tanstack/react-query';

import type { TaskProgressQuery, TaskCollaborationQuery } from '@/api/contracts.generated';
import { usePageQuery, useWorkspaceKey } from '@/api/queries';
import type { Member, TaskSummary } from '@/features/tasks/model';
import { $t } from '@/i18n';
import { useClient, useSession } from '@/workspace/session';
import type { Clarification } from './clarification';

export type Party = { type: string; id: string; name: string };
export type Agent = { id: string; name: string; color?: string; initials?: string; kind?: string; status?: string; description?: string; runtime?: { provider?: string; model?: string; effort?: string }; sourceAgentId?: string; type?: string };
export type Question = {
  id: string; sender: Party; recipient: Party; content: string; createdAt: string; sequence?: number; attachments?: Attachment[];
  workflowNodeId?: string; traceId?: string; startMessageId?: string; clarification?: Clarification;
};
export type Trace = { id: string; agentId: string; workflowNodeId?: string; type: string; status: string; startedAt?: string; endedAt?: string; error?: unknown; dispatchId?: string };
export type Dispatch = {
  id: string; status: string; autoRetry?: import('@shared/console-projections.mjs').AutoRetry; nextRetryAt?: string | null; interactionOnly?: boolean;
  traceIds: string[]; escalatedAt?: string; waitingMessageId?: string | null; sourceMessageId?: string | null; recipientAgentId?: string; workflowNodeId?: string;
};
export type WorkflowNode = { id: string; title?: string; name?: string; description?: string; type?: string; deliverable?: string };
export type RunTask = TaskSummary & {
  sourceChat?:{conversationId:string;messageId:string};
  workflowSnapshot?: { name?: string; nodes?: WorkflowNode[]; edges?: unknown[] } | null;
  automationId?: string; workspacePath?: string; managerAgentId?: string;
};
export type Run = {
  id: string; taskId: string; status: string; workspacePath?: string; manager: Agent; participants: Agent[];
  workflowNodeStatuses?: Record<string, 'pending' | 'running' | 'completed' | 'skipped' | 'blocked'>; waitingNodeId?: string | null; startedAt?: string; completedAt?: string | null;
  failure?: { message?: string; phase?: string; dispatchId?: string } | null; summary?: string | null;
  acceptanceRequest?: { summary?: string; traceId?: string } | null; deliveryReview?: { findings?: string[]; traceId?: string } | null;
  acceptanceReport?: string | null; traceCount?: number; traceCounts?: Record<string, number>; removedParticipantIds?: string[];
  idlePatrolStopped?: boolean; blockedReason?: string; pauseReason?: string; task: RunTask;
};
export type Workspace = {
  taskUsage?: {totals:{calls:number;totalTokens:number | null;costUsd:number | null;recordedCalls:number;costCoverage:{reported:number;total:number}}};
  run: Run; traces?: Trace[]; dispatches?: Dispatch[]; pendingQuestions?: Question[]; failureEvents?: unknown[];
  deletedAgentIds?: string[]; artifacts?: Array<{ id: string; name: string }>;
};
export type Attachment = { id: string; name: string; bytes?: number; mediaType?: string; sha256?: string };
export type CollaborationRecord = {
  addressedRecipients?: Array<{id:string;name:string}>;
  sequence?: number;
  id: string; clientRequestId?: string; timestamp: string; category: string; interactionKind?: string; senderType: string; senderId: string | null;
  from: string; to: string | null; recipientType?: string | null; title: string; content: string; attachments?: Attachment[];
  status: string; statusCode: string; tone: string; canReply: boolean; replyId: string; traceId?: string | null;
  executionTraceId?: string | null; startMessageId?: string | null; reason?: string | null;
  clarification?: Clarification; replyToMessageId?: string | null; replyToSequence?: number | null;
  clarificationBatchId?: string; clarificationBatchSize?: number; replyContent?: string;
  clarificationAnswer?: { selectedIndices: number[]; text: string } | null;
  clarificationQuestions?: Array<{ id: string; content: string; clarification?: Clarification | null; attachments?: Attachment[] }>;
  clarificationAnswers?: Array<{ id: string; questionId: string; question: string; content: string; attachments?: Attachment[] }>;
  messageIds?: string[];
};

/** Keep older unanswered questions reachable even when their history page is not loaded. */
export function pendingQuestionRecord(question: Question): CollaborationRecord {
  return {
    id: question.id, sequence: question.sequence, timestamp: question.createdAt, category: 'message', interactionKind: 'question',
    senderType: question.sender.type, senderId: question.sender.id, from: question.sender.name,
    to: question.recipient.name, recipientType: question.recipient.type, title: $t('请求澄清'), content: question.content,
    attachments: question.attachments, status: '', statusCode: 'waiting', tone: 'warning', canReply: true, replyId: question.id,
    traceId: question.traceId, startMessageId: question.startMessageId, clarification: question.clarification,
    clarificationBatchId: question.traceId || question.id, clarificationBatchSize: 1,
  };
}
type CollaborationPage = { items: CollaborationRecord[]; hasMore: boolean; nextBefore: string | null; total: number };

export function useTaskDetail(taskId: string) {
  const client = useClient();
  const scope = useWorkspaceKey();
  return useQuery({
    ...usePageQuery(15_000),
    queryKey: [...scope, 'task', taskId],
    queryFn: () => client.get<{ task: RunTask }>(`/api/tasks/${encodeURIComponent(taskId)}`).then((result) => result.task),
  });
}

/** Compact Run read model, refreshed after live events (debounced like the Mac). */
export function useRunWorkspace(runId: string | undefined) {
  const client = useClient();
  const scope = useWorkspaceKey();
  const { live } = useSession();
  const query = useQuery({
    ...usePageQuery(15_000, live ? 60_000 : 10_000, Boolean(runId)),
    queryKey: [...scope, 'run', runId],
    queryFn: () => client.get<Workspace>(`/api/runs/${encodeURIComponent(runId as string)}/workspace`, { view: 'compact' } satisfies TaskProgressQuery),
  });

  return { ...query, live };
}

/** Paged collaboration records (newest page first, older pages on demand). */
export function useCollaboration(runId: string | undefined) {
  const client = useClient();
  const scope = useWorkspaceKey();
  return useInfiniteQuery({
    ...usePageQuery(15_000, 15_000, Boolean(runId)),
    queryKey: [...scope, 'collaboration', runId],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      client.get<CollaborationPage>(`/api/runs/${encodeURIComponent(runId as string)}/collaboration`, { limit: 30, human: false, before: pageParam ?? undefined } satisfies TaskCollaborationQuery),
    getNextPageParam: (page) => (page.hasMore ? page.nextBefore : undefined),
  });
}

export type ReplyReceipt = {
  message: { id: string; replyToMessageId: string; clientRequestId: string; createdAt: string };
  resumed: boolean;
};

// A successful POST is already authoritative. Do not wait for two independent
// reads (including all older pages) before displaying the saved answer.
export function applyReplyReceipt(cache: QueryClient, scope: QueryKey, run: Run, question: Question, receipt: ReplyReceipt) {
  const { message, resumed } = receipt;
  const runKey = [...scope, 'run', run.id];
  const historyKey = [...scope, 'collaboration', run.id];
  const projected: CollaborationRecord[] = collaborationRecords({
    run, messages: [{ ...question, kind: 'clarification_question' }, message],
  });
  const answer = projected.find(record => record.id === message.id);
  if (!answer || message.replyToMessageId !== question.id) return;

  // An in-flight pre-submit snapshot must not overwrite the receipt.
  for (const queryKey of [runKey, historyKey]) void cache.cancelQueries({ queryKey, exact: true });
  cache.setQueryData<InfiniteData<CollaborationPage>>(historyKey, current => {
    const history = current ?? { pages: [{ items: [], total: 0, hasMore: false, nextBefore: null }], pageParams: [null] };
    const exists = history.pages.some(page => page.items.some(item => item.id === message.id));
    const pages = history.pages.map((page, index) => {
      const items = page.items.map(item => item.id === question.id
        ? { ...item, status: '', statusCode: 'answered', canReply: false } : item);
      if (!index && !exists) items.push(answer);
      return { ...page, items, total: page.total + (exists ? 0 : 1) };
    });
    return { ...history, pages };
  });
  cache.setQueryData<Workspace>(runKey, current => {
    if (!current) return current;
    const pendingQuestions = (current.pendingQuestions || []).filter(item => item.id !== question.id);
    const running = resumed && current.run.status === 'awaiting_human' &&
      !pendingQuestions.some(item => item.recipient.type === 'human');
    return { ...current, pendingQuestions, run: running
      ? { ...current.run, status: 'running', task: { ...current.run.task, status: 'running' } }
      : current.run };
  });
}

/** Merge pages oldest → newest without duplicates. */
export function collaborationItems(pages: CollaborationPage[] | undefined): CollaborationRecord[] {
  const byId = new Map<string, CollaborationRecord>();
  for (const page of [...(pages || [])].reverse()) for (const item of page.items) byId.set(item.id, item);
  return [...byId.values()].sort((a, b) => Number(b.interactionKind === "task_created") - Number(a.interactionKind === "task_created") || Date.parse(a.timestamp) - Date.parse(b.timestamp));
}

// Same recovery semantics as the Mac task workspace (web/app.js).
export function retryableDispatches(workspace: Workspace): Dispatch[] {
  const run = workspace.run;
  if (!run || run.task?.archivedAt) return [];
  return (workspace.dispatches || []).filter((item) => item.status === 'queued' && item.nextRetryAt && (['planning', 'running', 'review'].includes(run.status) || item.interactionOnly));
}

export function failedRunRecovery(workspace: Workspace): { type: 'node' | 'orchestration'; nodeIds: string[] } | null {
  const run = workspace.run;
  if (!run || run.status !== 'failed' || run.task?.archivedAt) return null;
  if (run.failure?.phase === 'workspace_baseline_missing') return null;
  const nodeIds = [...new Set((workspace.traces || []).filter((trace) => {
    if (trace.status !== 'failed' || !['node', 'instruction', 'consultation'].includes(trace.type)) return false;
    const delivery = (workspace.dispatches || []).find((item) => item.traceIds.includes(trace.id));
    if (run.failure?.dispatchId && delivery?.id !== run.failure.dispatchId) return false;
    return !delivery || (!delivery.interactionOnly && !delivery.escalatedAt && ['cancelled', 'queued'].includes(delivery.status) && delivery.traceIds.at(-1) === trace.id);
  }).map((trace) => trace.workflowNodeId as string))];
  return nodeIds.length ? { type: 'node', nodeIds } : { type: 'orchestration', nodeIds: [] };
}

export function acceptanceReview(workspace: Workspace | undefined, history = false) {
  const run = workspace?.run;
  if (!run || !(history ? ['awaiting_acceptance', 'completed'].includes(run.status) : run.status === 'awaiting_acceptance' && !run.task?.archivedAt)) return null;
  return { report: run.acceptanceReport || null };
}

/** Members that cannot be removed now, with the reason shown in the picker (same rules as the Mac and the Store). */
export function lockedMembers(workspace: Workspace): Map<string, string> {
  const locked = new Map<string, string>();
  const busy = $t('此员工有尚未结束的执行或交接');
  for (const trace of workspace.traces || []) if (trace.status === 'running') locked.set(trace.agentId, busy);
  for (const delivery of workspace.dispatches || []) if (delivery.recipientAgentId && !['done', 'cancelled'].includes(delivery.status)) locked.set(delivery.recipientAgentId, busy);
  locked.set(workspace.run.manager.id, $t('必须保留当前项目经理'));
  return locked;
}

export type TaskMemberPicker = { currentIds: string[]; choices: Member[]; locked: Map<string, string> };

/** Current members first, excluding the manager's source profile from candidates. */
export function taskMemberPicker(workspace: Workspace, catalog: Member[], saving: TaskMemberPicker | null): TaskMemberPicker {
  if (saving) return saving;
  const current = workspaceAgents(workspace, catalog) as Member[];
  const currentIds = current.map(member => member.id);
  const used = new Set(currentIds);
  const candidates = catalog.filter(agent => agent.status === 'active' &&
    agent.id !== workspace.run.manager.sourceAgentId && !used.has(agent.id));
  return { currentIds, choices: [...current, ...candidates], locked: lockedMembers(workspace) };
}
