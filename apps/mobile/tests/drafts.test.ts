import assert from 'node:assert/strict';
import test from 'node:test';
import { editable, memberSelectionIssue, saveDraft, startDraft, taskListPath } from '../src/features/tasks/drafts.ts';

test('only unarchived manual drafts without a run are editable', () => {
  const draft = { kind: 'manual', status: 'backlog', archivedAt: null };
  assert.ok(editable(draft));
  for (const change of [{ kind: 'automation' }, { archivedAt: '2026-12-01' }, { status: 'running' },
    { runs: [{ id: 'r', taskId: 't', status: 'done' }] }]) {
    assert.equal(editable({ ...draft, ...change }), false);
  }
});

test('task directory opens a draft directly even when the summary omits kind', () => {
  const draft = { status: 'backlog', archivedAt: null, runs: [] };
  assert.equal(taskListPath(draft), '/task/compose');
  assert.equal(taskListPath({ ...draft, kind: 'manual' }), '/task/compose');
  assert.equal(editable(draft), false);
  for (const change of [{ status: 'running' }, { kind: 'automation' }, { archivedAt: '2026-12-28' },
    { runs: [{ id: 'r', taskId: 't', status: 'done' }] }]) {
    assert.equal(taskListPath({ ...draft, ...change }), '/task/[taskId]');
  }
});

test('a lost start response reads the original task once and never replays start', async () => {
  const calls: string[] = [];
  const client = {
    async post(path: string) { calls.push(path); throw new Error('offline'); },
    async get<T>(path: string) { calls.push(path); return { task: { runs: [{ id: 'r' }] } } as T; },
  };
  assert.equal(await startDraft(client, 't'), 'r');
  assert.deepEqual(calls, ['/api/tasks/t/run', '/api/tasks/t']);
  assert.deepEqual(await startDraft({ ...client, get: async () => { throw new Error('offline'); } }, 't'), { unconfirmed: 'offline' });
});

test('explicit rejection preserves the error and does not retry', async () => {
  const error = Object.assign(new Error('rejected'), { status: 400 });
  await assert.rejects(startDraft({
    post: async () => { throw error; },
    get: async () => assert.fail('unexpected lookup'),
  }, 't'), error);
});

test('save creates one task without starting and edits the same ID', async () => {
  const input = { title: 'draft', objective: 'research', memberAgentIds: ['m'], managerAgentId: 'm', projectId: 'p' };
  const calls: unknown[] = [];
  const client = {
    async post<T>(path: string, body: unknown) { calls.push(['POST', path, body]); return { task: { id: 't' } } as T; },
    async put<T>(path: string, body: unknown) { calls.push(['PUT', path, body]); return { task: { id: 't' } } as T; },
  };
  const { task } = await saveDraft(client, input);
  const edit = { ...input, title: 'edited' };
  await saveDraft(client, edit, task.id);
  assert.deepEqual(calls, [['POST', '/api/tasks', input], ['PUT', '/api/tasks/t', edit]]);
});

test('member feedback follows current members, manager and availability', () => {
  assert.equal(memberSelectionIssue([], null, []), 'empty');
  assert.equal(memberSelectionIssue(['m'], null, []), 'manager');
  assert.equal(memberSelectionIssue(['m'], 'm', []), null);
  assert.equal(memberSelectionIssue(['m'], 'm', ['m']), 'unavailable');
  assert.equal(memberSelectionIssue(['n'], 'm', []), 'manager');
  assert.equal(memberSelectionIssue(['n'], 'n', []), null);
});
