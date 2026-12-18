import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL, NONE, moveInput, projectMatches, taskProject, visibleProjects } from '../src/features/tasks/projects.ts';

const projects = [
  { id: 'a', name: 'Alpha', color: 'blue', archivedAt: '2026-12-01', count: 1 },
  { id: 'b', name: 'Beta', color: 'green', archivedAt: null, count: 2 },
];

test('project filters distinguish unassigned and all without excluding archived project history', () => {
  const tasks = [undefined, null, 'a', 'b'];
  const matching = (scope: string) => tasks.filter(id => projectMatches(id, scope));
  assert.deepEqual(matching(ALL), tasks);
  assert.deepEqual(matching(NONE), [undefined, null]);
  assert.deepEqual(matching('a'), ['a']);
  assert.deepEqual(visibleProjects(projects, ' ALp ', true), [projects[0]]);
  assert.deepEqual(visibleProjects(projects, '', false), [projects[1]]);
  assert.deepEqual(visibleProjects(projects, '', true), [projects[1], projects[0]]);
});

test('new and existing task assignments are mutually exclusive and never send a color', () => {
  assert.deepEqual(taskProject(ALL), { projectId: null });
  assert.deepEqual(taskProject(NONE), { projectId: null });
  assert.deepEqual(taskProject('a'), { projectId: 'a' });
  assert.deepEqual(taskProject('a', ' Beta '), { newProject: { name: 'Beta' } });
});

test('one batch moves selected tasks, none removes membership, all is never an assignment', () => {
  assert.deepEqual(moveInput(['1', '2', '1'], 'a'), {taskIds:['1','2'], projectId:'a'});
  assert.deepEqual(moveInput(['1'], NONE), {taskIds:['1'], projectId:null});
  assert.throws(() => moveInput(['1'], ALL));
  assert.throws(() => moveInput([], 'b'));
});
