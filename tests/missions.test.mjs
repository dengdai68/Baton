import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createCatalogFixtureStore } from './fixture-store.mjs';
import { createStore } from '../server/store.mjs';
import { startHttpService } from './fixtures/http-service.mjs';
import { execute } from '../cli/main.mjs';

const employee = 'agent_analyst';
const input = { objective: '监控推荐位表现', memberAgentIds: [employee] };
const task = { key: 'observe-12', title: '查看数据', objective: '分析点击率', managerAgentId: employee, memberAgentIds: [] };
const plan = {
  summary: '分析',
  coordinatorId: employee,
  duties: [{ agentId: employee, duty: '分析数据' }],
  tasks: [task],
  nextAt: '',
};

test('Mission leases, crash recovery, atomic dispatch, feedback and user control', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'baton-goal-'));
  const options = { workspaceRoot: root, databasePath: join(root, 'data.sqlite') };
  let s = createCatalogFixtureStore(options);
  t.after(async () => {
    s.close();
    await rm(root, { recursive: true, force: true });
  });
  assert.throws(() => s.createMission({ objective: '没有成员' }));
  const m = s.createMission(input);
  const a = s.claimMission(m.id);
  assert.equal(s.claimMission(m.id), undefined);
  s.close();
  s = createStore(options);
  s.recoverMissions();
  const b = s.claimMission(m.id);
  assert.notEqual(a.token, b.token);
  assert.deepEqual(s.finishMission(m.id, a.token, plan), []);
  assert.throws(() => s.finishMission(m.id, b.token, { ...plan, tasks: [task, { ...task, key: 'two', managerAgentId: 'missing' }] }));
  assert.equal(s.getMission(m.id).tasks.length, 0);
  assert.equal(s.listTasks().length, 0);
  const [run] = s.finishMission(m.id, b.token, plan);
  assert.equal(s.getRunTask(run).missionId, m.id);
  assert.equal(s.getMission(m.id).tasks[0].workspacePath,s.getRunTask(run).workspacePath);
  assert.notEqual(s.getMission(m.id).tasks[0].workspacePath,m.workspacePath);
  assert.equal(s.getRunTask(run).missionPath, m.workspacePath);
  assert.equal(s.listMissions({ agentId: employee }).missions[0].duty, '分析数据');
  assert.deepEqual(s.dueMissions(), []);
  s.updateRun(run, { status: 'running' });
  s.requestHumanAcceptance(run);
  assert.deepEqual(s.dueMissions(), [m.id]);
  const c = s.claimMission(m.id);
  assert.deepEqual(s.finishMission(m.id, c.token, plan), []);
  assert.deepEqual(s.dueMissions(), []);
  assert.equal(s.getMission(m.id).tasks.length, 1);
  s.confirmRunCompletion(run);
  assert.deepEqual(s.dueMissions(), [m.id]);
  const d = s.claimMission(m.id);
  s.updateMission(m.id, { action: 'pause' });
  assert.deepEqual(s.finishMission(m.id, d.token, plan), []);
  assert.deepEqual(s.dueMissions(), []);
  s.updateMission(m.id, { action: 'resume' });
  const e = s.claimMission(m.id);
  s.finishMission(m.id, e.token, { ...plan, nextAt: new Date(Date.now() + 300000).toISOString() });
  assert.deepEqual(s.dueMissions(), []);
  assert.deepEqual(s.dueMissions(Date.now() + 400000), [m.id]);
  s.updateMission(m.id, { action: 'end' });
  assert.throws(() => s.updateMission(m.id, { action: 'resume' }));
  assert.deepEqual(s.dueMissions(), []);
  assert.equal(s.getRun(run).status, 'completed');
});

test('Mission authenticated HTTP and CLI share ID resolution, files and lifecycle', async (t) => {
  const service = await startHttpService(t, async (paths) => {
    const s = createCatalogFixtureStore({
      databasePath: paths.databasePath,
      workspaceRoot: paths.workspaceRoot,
      configurationDirectory: paths.controlRoot,
    });
    try {
      const m = s.createMission(input);
      s.updateMission(m.id, { action: 'pause' });
      await mkdir(m.workspacePath, { recursive: true });
      await writeFile(join(m.workspacePath, 'notes.md'), 'Sample');
      await symlink(paths.databasePath, join(m.workspacePath, 'link'));
      return { ...m, dir: paths.controlRoot };
    } finally {
      s.close();
    }
  });
  const { request, credentials, fixture: m } = service;
  assert.equal((await request('/api/missions', { authenticated: false })).status, 401);
  const health = await request('/api/health');
  const { instanceId } = await health.json();
  const dir = await mkdtemp(join(m.dir, 'mission-cli-'));
  const endpoint = join(dir, 'endpoint.json'), session = join(dir, 'session.json');
  await writeFile(endpoint, JSON.stringify({ origin: new URL(health.url).origin, instanceId }), { mode: 0o600 });
  const cli = (args, data = '') =>
    execute([...args, '--endpoint-file', endpoint, '--session-file', session], { stdin: Readable.from([Buffer.from(data)]) });
  await cli(['auth', 'login', '--username', credentials.username, '--password-stdin'], credentials.password + '\n');
  const missions = (args, body) => cli(['missions', ...args], JSON.stringify(body));
  assert.equal((await missions(['list', '--all', '--search', '推荐位'])).items.length, 1);
  assert.equal((await missions(['get', m.id])).mission.status, 'paused');
  assert.equal((await missions(['files', m.id])).entries[0].name, 'notes.md');
  assert.equal((await missions(['file', m.id, '--path', 'notes.md'])).content, 'Sample');
  await assert.rejects(missions(['file', m.id, '--path', 'link']));
  await assert.rejects(missions(['file', m.id, '--path', '../notes.md']));
  const created = (await missions(['create', '--file', '-'], { ...input, memberAgentIds: [m.members[0].name] })).mission;
  assert.equal(created.members[0].id, employee);
  assert.equal((await missions(['update', created.id, '--file', '-'], { action: 'end' })).mission.status, 'ended');
  await assert.rejects(missions(['update', created.id, '--file', '-'], { action: 'wake' }));
});

test('Team selection merges individuals, first failure hands off once, later failure waits for an explicit wake', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'baton-goal-team-'));
  const s = createCatalogFixtureStore({ workspaceRoot: root, databasePath: join(root, 'state.sqlite') });
  t.after(async () => {
    s.close();
    await rm(root, { recursive: true, force: true });
  });
  const m = s.createMission({ ...input, teamIds: ['team_product_delivery'] });
  const ids = m.members.map((a) => a.id);
  assert.equal(ids.filter((id) => id === employee).length, 1);
  assert.ok(ids.includes('agent_engineer'));
  const a = s.claimMission(m.id);
  s.failMission(m.id, a.token, 'Unavailable');
  assert.equal(s.getMission(m.id).phase, 'queued');
  const b = s.claimMission(m.id);
  assert.notEqual(a.actorId, b.actorId);
  s.finishMission(m.id, b.token, { ...plan, coordinatorId: b.actorId, tasks: [] });
  assert.deepEqual(s.dueMissions(), []);
  s.updateMission(m.id, { action: 'message', content: '请更新进度' });
  const c = s.claimMission(m.id);
  assert.equal(c.actorId, b.actorId);
  s.failMission(m.id, c.token, 'Unavailable');
  assert.deepEqual(s.dueMissions(), []);
  assert.equal(s.getMission(m.id).phase, 'failed');
  s.updateMission(m.id, { action: 'wake' });
  assert.deepEqual(s.dueMissions(), [m.id]);
  const d = s.claimMission(m.id);
  s.updateMission(m.id, { action: 'message', content: '请先等我' });
  assert.deepEqual(s.finishMission(m.id, d.token, plan), []);
  assert.equal(s.getMission(m.id).tasks.length, 0);
});

test('User documents use independent names and reject path traversal and oversize input', async (t) => {
  const { createRunFiles } = await import('../server/run-files.mjs');
  const root = await mkdtemp(join(tmpdir(), 'baton-goal-files-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const m = { workspacePath: root }, files = createRunFiles({ root: join(root, 'records') });
  const first = await files.addMissionDocument(m, { name: '来源.csv', text: '1,2' });
  const second = await files.addMissionDocument(m, { name: '来源.csv', text: '3,4' });
  assert.notEqual(first, second);
  assert.equal((await files.readWorkingFile(m, first)).content, '1,2');
  assert.equal((await files.readWorkingFile(m, second)).content, '3,4');
  for (const name of ['../abc.md', '../.env', 'test.sh', '/tmp/a.csv', 'a/b.json']) {
    await assert.rejects(files.addMissionDocument(m, { name, text: 'x' }));
  }
  await assert.rejects(files.addMissionDocument(m, { name: 'large.csv', text: 'x'.repeat(131073) }));
});

test('Mission identifies the unavailable runtime without exposing provider error text or dispatching a task', async (t) => {
  const { createMissionScheduler } = await import('../server/mission-scheduler.mjs');
  const root = await mkdtemp(join(tmpdir(), 'baton-goal-runtime-'));
  const s = createCatalogFixtureStore({ workspaceRoot: root, databasePath: join(root, 'state.sqlite'), runtimeInstalled: () => false });
  const scheduler = createMissionScheduler({store:s});
  t.after(async () => { scheduler.stop(); s.close(); await rm(root, {recursive:true,force:true}); });
  const m = s.createMission(input);
  scheduler.tick();
  for (let i=0; i<200 && scheduler.isActive(); i++) await new Promise(resolve=>setTimeout(resolve,10));
  const result = s.getMission(m.id);
  assert.equal(result.phase,'failed');
  assert.match(result.error,/未安装/);
  assert.equal(result.events.at(-1).actorId,employee);
  assert.equal(result.tasks.length,0);
  assert.deepEqual(s.dueMissions(),[]);
});
