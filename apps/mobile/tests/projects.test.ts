import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL, NONE, moveInput, pinSelection, projectMatches, taskProject, projectSections, visibleProjects } from '../src/features/tasks/projects.ts';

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

test('archive is collapsed by default, searchable, and excluded from move destinations', () => {
  const collapsed = projectSections(projects, '', true, false);
  assert.equal(collapsed.archivedCount, 1);
  assert.deepEqual(collapsed.sections.map(group=>group.data), [[projects[1]], []]);
  assert.deepEqual(projectSections(projects, '', true, true).sections[1].data, [projects[0]]);
  assert.deepEqual(projectSections(projects, 'alp', true, false).sections[1].data, [projects[0]]);
  assert.equal(projectSections(projects, '', false, true).sections.length, 1);
  assert.equal(projectSections(projects, 'alp', false, true).empty, true);
});

test('task selection pins only missing pins and unpins only fully pinned selections', () => {
  const pinned = {id:'p',pinnedAt:'2026-01-01'};
  const regular = {id:'r',pinnedAt:null};
  assert.deepEqual(pinSelection([regular]), {pinned:true,ids:['r']});
  assert.deepEqual(pinSelection([pinned,regular]), {pinned:true,ids:['r']});
  assert.deepEqual(pinSelection([pinned,{...pinned,id:'q'}]), {pinned:false,ids:['p','q']});
  assert.deepEqual(pinSelection([{id:'a',kind:'automation'},{id:'b',archivedAt:'2026-01-01'}]).ids, []);
});
