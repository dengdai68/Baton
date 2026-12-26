import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { clarificationBatches, editClarificationText, emptyReplyDraft, prepareClarificationReply, toggleClarificationOption } from '../src/features/workspace/clarification.ts';

// The pure projection lives beside React Query hooks; Node has no Metro aliases.
const stubs: Record<string, string> = {
  '@/api/queries': 'export const usePageQuery = () => ({}); export const useWorkspaceKey = () => [];',
  '@/workspace/session': 'export const useClient = () => null; export const useSession = () => null;',
  '@/i18n': 'export const $t = value => value;',
  '@tanstack/react-query': 'export class QueryObserver {}; export const useInfiniteQuery = () => ({}); export const useMutation = () => ({}); export const useQuery = () => ({}); export const useQueryClient = () => ({});',
};
const hook = registerHooks({ resolve(name, context, next) {
  return stubs[name] ? { url: 'data:text/javascript,' + encodeURIComponent(stubs[name]), shortCircuit: true } : next(name, context);
}});
const { pendingQuestionRecord } = await import('../src/features/workspace/data.ts');
hook.deregister();
type Question = import('../src/features/workspace/data.ts').Question;

test('only questions from the same trace share a batch submit surface', () => {
  const questions = [
    { id: 'q1', traceId: 'trace-a' },
    { id: 'q2', traceId: 'trace-a' },
    { id: 'q3', traceId: 'trace-b' },
    { id: 'q4' },
  ];
  assert.deepEqual(clarificationBatches(questions).map(batch => batch.map(question => question.id)), [['q1', 'q2'], ['q3'], ['q4']]);
});

test('typing a custom answer clears this question’s choices and preserves attachments', () => {
  const draft = { ...emptyReplyDraft, selectedIndices: [0, 2], error: 'retry' };
  const edited = editClarificationText(draft, '另一个方案');
  assert.deepEqual(edited.selectedIndices, []);
  assert.equal(edited.attachments, draft.attachments);
  assert.equal(edited.error, undefined);
  assert.deepEqual(draft.selectedIndices, [0, 2]);
  assert.deepEqual(editClarificationText(draft, ' ').selectedIndices, [0, 2]);
});

test('structured options have no default, support toggle/single selection and sorted indices', () => {
  assert.deepEqual(emptyReplyDraft.selectedIndices, []);
  assert.deepEqual(toggleClarificationOption([], 1, false), [1]);
  assert.deepEqual(toggleClarificationOption([1], 0, false), [0]);
  assert.deepEqual(toggleClarificationOption([1], 2, true), [1, 2]);
  assert.deepEqual(toggleClarificationOption([2], 0, true), [0, 2]);
  assert.deepEqual(toggleClarificationOption([0, 2], 2, true), [0]);
});

test('choice, free text, or attachment can each be an answer; an empty form cannot', () => {
  const id = (() => { let n = 0; return () => `request-${++n}`; })();
  assert.equal(prepareClarificationReply('question-1', '   ', emptyReplyDraft, id), null);
  const choice = prepareClarificationReply('question-1', '', { ...emptyReplyDraft, selectedIndices: [2, 0] }, id);
  assert.equal(choice?.input.replyToMessageId, 'question-1');
  assert.deepEqual(choice?.input.selectedIndices, [2, 0]);
  assert.equal(choice?.input.content, '');
  const text = prepareClarificationReply('question-1', ' other ', emptyReplyDraft, id);
  assert.equal(text?.input.content, 'other');
  assert.equal('selectedIndices' in text!.input, false);
  const attachment = { key: 'local-1', name: 'photo.jpg', uri: 'file:///photo.jpg' };
  const files = prepareClarificationReply('question-1', '', { ...emptyReplyDraft, attachments: [attachment] }, id);
  assert.ok(files);
});

test('retry reuses an id only for the unchanged answer and uploads stay in the original draft', () => {
  let n = 0;
  const id = () => `request-${++n}`;
  const file = { key: 'local-1', name: 'a.pdf', uri: 'file:///a.pdf' };
  const first = prepareClarificationReply('question-1', 'yes', { ...emptyReplyDraft, selectedIndices: [0], attachments: [file] }, id)!;
  const retry = { ...emptyReplyDraft, selectedIndices: [0], attachments: [file], attempt: first.attempt };
  assert.deepEqual(prepareClarificationReply('question-1', 'yes ', retry, id)?.attempt, first.attempt);
  file.uploaded = { id: 'server-1', name: 'a.pdf' };
  assert.deepEqual(prepareClarificationReply('question-1', 'yes', retry, id)?.attempt, first.attempt);
  const changed = prepareClarificationReply('question-1', 'yes and another', retry, id)!;
  assert.notEqual(changed.attempt.id, first.attempt.id);
  assert.equal(prepareClarificationReply('question-2', 'yes', { ...emptyReplyDraft, selectedIndices: [0], attachments: [file] }, id)?.attempt.id, 'request-3');
});

test('an off-page pending question is projected without a fabricated answer', () => {
  const question: Question = {
    id: 'question-1', sequence: 42, createdAt: '2026-12-26T00:00:00.000Z', content: 'Choose',
    sender: { type: 'agent', id: 'a1', name: 'Agent' }, recipient: { type: 'human', id: 'h1', name: 'You' },
    clarification: { reason: 'Needed', options: [{ label: 'A' }], multiSelect: false },
  };
  const row = pendingQuestionRecord(question);
  assert.equal(row.canReply, true);
  assert.equal(row.sequence, 42);
  assert.equal(row.clarification, question.clarification);
  assert.equal(row.statusCode, 'waiting');
  assert.equal(row.replyId, question.id);
});
