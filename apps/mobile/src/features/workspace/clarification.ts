import type { LocalAttachment } from '@/lib/attachments';

export type Clarification = {
  questions?: Array<Clarification & { question: string }>;
  reason: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect: boolean;
  allowInput?: boolean;
};

type ReplyAttempt = { id: string; signature: string };
export type ReplyDraft = {
  selectedIndices: number[];
  attachments: LocalAttachment[];
  error?: string;
  attempt?: ReplyAttempt;
};

export const emptyReplyDraft: ReplyDraft = { selectedIndices: [], attachments: [] };

export function editClarificationText(draft: ReplyDraft, text: string): ReplyDraft {
  return { ...draft, selectedIndices: text.trim() ? [] : draft.selectedIndices, error: undefined };
}

/** Only questions saved by the same execution share a visible submit action. */
export function clarificationBatches<T extends { id: string; traceId?: string }>(questions: T[]): T[][] {
  const batches = new Map<string, T[]>();
  for (const question of questions) {
    const key = question.traceId || question.id;
    const batch = batches.get(key) || [];
    batch.push(question);
    batches.set(key, batch);
  }
  return [...batches.values()];
}

export function toggleClarificationOption(selected: number[], index: number, multiSelect: boolean): number[] {
  if (selected.includes(index)) return selected.filter((value) => value !== index);
  return multiSelect ? [...selected, index].sort((a, b) => a - b) : [index];
}

/** Retry the same logical reply after an ambiguous connection failure. */
export function prepareClarificationReply(replyToMessageId: string, text: string, draft: ReplyDraft, nextId: () => string) {
  const content = text.trim();
  const { selectedIndices, attachments } = draft;
  if (!content && !selectedIndices.length && !attachments.length) return null;
  const signature = JSON.stringify([replyToMessageId, content, selectedIndices, attachments.map(({ key }) => key)]);
  const attempt = draft.attempt?.signature === signature ? draft.attempt : { id: nextId(), signature };
  return {
    attempt,
    input: { replyToMessageId, clientRequestId: attempt.id, content, ...(selectedIndices.length > 0 && { selectedIndices }) },
  };
}
