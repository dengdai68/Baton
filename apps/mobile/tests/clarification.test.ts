import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { QueryClient } from '@tanstack/react-query';

import { clarificationBatches, editClarificationText, emptyReplyDraft, prepareClarificationReply, toggleClarificationOption } from '../src/features/workspace/clarification.ts';

// The pure projection lives beside React Query hooks; Node has no Metro aliases.
const stubs: Record<string, string> = {
  '@/api/queries': 'export const usePageQuery = () => ({}); export const useWorkspaceKey = () => [];',
  '@/workspace/session': 'export const useClient = () => null; export const useSession = () => null;',
  '@/i18n': 'export const $t = value => value;',
  '@tanstack/react-query': 'export class QueryObserver {}; export const useInfiniteQuery = () => ({}); export const useMutation = () => ({}); export const useQuery = () => ({}); export const useQueryClient = () => ({});',
};
const hook = registerHooks({ resolve(name, context, next) {
  if (name === '@shared/console-projections.mjs') return next('../../../client/console-projections.mjs', { ...context, parentURL: import.meta.url });
  return stubs[name] ? { url: 'data:text/javascript,' + encodeURIComponent(stubs[name]), shortCircuit: true } : next(name, context);
}});
const { pendingQuestionRecord, applyReplyReceipt, collaborationItems, taskMemberPicker } = await import('../src/features/workspace/data.ts');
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

test('a saved reply survives late reads, re-entry and repeated receipts without losing history', async () => {
  const cache = new QueryClient();
  const scope = ['ws', 'mac'];
  const run = { id: 'r', status: 'awaiting_human', task: { status: 'awaiting_human' } };
  const human = { type: 'human', id: 'h', name: 'Me' };
  const agent = { type: 'agent', id: 'a', name: 'Agent' };
  const question = { id: 'q', sender: agent, recipient: human, content: 'Ready?', sequence: 81, createdAt: '2026-12-29T13:08:50Z' };
  const message = { id: 'a', clientRequestId: 'req', kind: 'clarification_answer', sender: human, recipient: agent,
    replyToMessageId: 'q', content: 'Ready', createdAt: '2026-12-29T13:13:49Z' };
  const runKey = [...scope, 'run', run.id], historyKey = [...scope, 'collaboration', run.id];
  const old = { run, pendingQuestions: [question] };
  const history = { pages: [{ items: [pendingQuestionRecord(question)], total: 2, nextBefore: 'older' },
    { items: [{ id: 'old' }], total: 2 }], pageParams: [null, 'older'] };
  cache.setQueryData(runKey, old);
  cache.setQueryData(historyKey, history);
  const delayed = Promise.withResolvers<void>();
  const reads = Promise.allSettled([cache.fetchQuery({ queryKey: runKey, queryFn: async () => { await delayed.promise; return old; } }),
    cache.fetchQuery({ queryKey: historyKey, queryFn: async () => { await delayed.promise; return history; } })]);
  const apply = () => applyReplyReceipt(cache, scope, run, question, { message, resumed: true });
  apply();
  delayed.resolve();
  await reads;
  assert.equal(cache.getQueryData(runKey).run.status, 'running');
  assert.equal(cache.getQueryData(historyKey).pages[0].items[1].content, 'Ready');
  apply();
  const saved = cache.getQueryData(historyKey);
  assert.equal(saved.pages[0].total, 3);
  assert.equal(saved.pages[0].items[0].canReply, false);
  assert.equal(saved.pages[0].items[0].status, '');
  assert.equal(saved.pages[0].items[1].replyToSequence, 81);
  assert.equal(collaborationItems(saved.pages).length, 3);
  assert.deepEqual(saved.pageParams, history.pageParams);
  assert.deepEqual(cache.getQueryData(runKey).pendingQuestions, []);
  cache.setQueryData(runKey, {run, pendingQuestions: [question, {...question, id:'other'}]});
  apply();
  assert.equal(cache.getQueryData(runKey).run.status, 'awaiting_human');
  assert.deepEqual(cache.getQueryData(runKey).pendingQuestions.map(q => q.id), ['other']);
  cache.clear();
});

test('a batch receipt keeps question text and per-answer files without assuming the run resumed', () => {
  const cache = new QueryClient();
  const scope = ['ws', 'mac'];
  const run = { id: 'r', status: 'awaiting_human', task: { status: 'awaiting_human' } };
  const human = { type: 'human', id: 'h', name: 'Me' };
  const agent = { type: 'agent', id: 'agent', name: 'Agent' };
  const question = { id: 'q', sender: agent, recipient: human, sequence: 81, content: 'Two questions',
    createdAt: '2026-12-29T13:08:50Z', clarification: {questions: [{question:'Where?'}, {question:'File?'}]} };
  const file = { id: 'file', name: 'demo.png' };
  const message = { id: 'answer', clientRequestId: 'req', kind: 'clarification_answer', sender: human, recipient: agent,
    replyToMessageId: 'q', content: '1. Here\n2. See file', createdAt: '2026-12-29T13:13:49Z', attachments: [file],
    clarificationAnswer: { answers: [{content:'Here', attachmentIndices:[]}, {content:'', attachmentIndices:[0]}] } };
  const runKey = [...scope, 'run', run.id];
  cache.setQueryData(runKey, { run, pendingQuestions: [question] });
  applyReplyReceipt(cache, scope, run, question, {message, resumed:false});
  const saved = cache.getQueryData([...scope, 'collaboration', run.id]);
  const answers = saved.pages[0].items.find(row=>row.id===message.id).clarificationAnswers;
  assert.deepEqual(answers.map(row=>[row.question, row.content, row.attachments]), [['Where?', 'Here', []], ['File?', '', [file]]]);
  assert.equal(cache.getQueryData(runKey).run.status, 'awaiting_human');
  cache.clear();
});

test('saving task members keeps picker rows stable across live refresh, then reopens in current-member order', () => {
  const catalog = Array.from({ length: 30 }, (_, i) => ({ id: 'a' + i, name: 'Agent ' + i, type: 'agent', status: 'active' }));
  const manager = { ...catalog[0], id: 'manager', sourceAgentId: 'a0' };
  const workspace = (participants: typeof catalog) => ({
    run: { manager, participants }, traces: [{ status: 'running', agentId: 'a2' }],
  }) as import('../src/features/workspace/data.ts').Workspace;
  const before = workspace(catalog.slice(1, 7));
  const added = workspace([...catalog.slice(1, 7), catalog[20]]);
  const saving = taskMemberPicker(before, catalog, null);
  assert.equal(saving.choices[20].id, 'a20');
  assert.equal(saving.choices.some(a => a.id === 'a0'), false);
  assert.deepEqual([...saving.locked.keys()].sort(), ['a2', 'manager']);
  assert.equal(taskMemberPicker(added, [...catalog].reverse(), saving), saving);
  const reopened = taskMemberPicker(added, catalog, null);
  assert.equal(reopened.choices[7].id, 'a20');
  assert.equal(reopened.choices.filter(a => a.id === 'a20').length, 1);
  assert.equal(taskMemberPicker(before, catalog, reopened), reopened);
  assert.deepEqual(taskMemberPicker(before, catalog, null).currentIds, saving.currentIds);
});
