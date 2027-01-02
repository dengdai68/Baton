import assert from 'node:assert/strict';
import test from 'node:test';
import { taskControls } from '../src/features/tasks/controls.ts';

const task = { status: 'running', archivedAt: null, deletionBlockedBy: 'active' };
test('task details preserve pause and resume eligibility and place terminate last', () => {
  for (const status of ['planning', 'running', 'awaiting_human', 'review'])
    assert.deepEqual(taskControls(task, status), ['pause', 'terminate']);
  assert.deepEqual(taskControls(task, 'paused'), ['resume', 'terminate']);
  for (const status of ['failed', 'awaiting_acceptance'])
    assert.deepEqual(taskControls({...task, deletionBlockedBy: null}, status), ['delete', 'terminate']);
  for (const status of ['cancelled', 'completed', undefined])
    assert.deepEqual(taskControls(task, status), []);
});

test('draft and completed tasks retain delete, archive and restore without a run menu', () => {
  const draft = {...task, status: 'backlog', deletionBlockedBy: null};
  assert.deepEqual(taskControls(draft), ['delete']);
  assert.deepEqual(taskControls({...draft, status: 'done'}, 'completed'), ['archive', 'delete']);
  assert.deepEqual(taskControls({...draft, status: 'done', archivedAt: '2027-01-01'}, 'completed'), ['restore', 'delete']);
});
