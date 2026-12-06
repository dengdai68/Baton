// Exercise the desktop authentication boundary and every legacy route against disposable state.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAuth } from '../server/auth.mjs';
import { desktopServiceStoragePaths } from '../server/data-home.mjs';
import { createCatalogFixtureStore } from './fixture-store.mjs';

const manifest = JSON.parse(await readFile(new URL('./fixtures/http-routes.json', import.meta.url)));

/** Use a terminal Run so the write-accounting lookup succeeds without scheduling a Provider. */
async function startFixture(t) {
  const home = await mkdtemp(join(tmpdir(), 'baton-http-routes-'));
  let child;
  t.after(async () => {
    try {
      if (child && child.exitCode === null && !child.signalCode) {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      }
    } finally { await rm(home, { recursive: true, force: true }); }
  });
  const paths = desktopServiceStoragePaths({ home, env: {} });
  await mkdir(dirname(paths.databasePath), { recursive: true });
  const store = createCatalogFixtureStore({ databasePath: paths.databasePath, workspaceRoot: paths.workspaceRoot, configurationDirectory: paths.controlRoot });
  let runId;
  try {
    const task = store.createTask({ title: 'HTTP fixture', objective: 'Check routing', managerAgentId: 'agent_analyst', memberAgentIds: ['agent_analyst'] });
    runId = store.createRun(task.id).id;
    store.cancelRun(runId, 'HTTP fixture');
  } finally { store.close(); }

  const credentials = { username: 'fixture', password: randomBytes(24).toString('hex') };
  const auth = createAuth({ databasePath: paths.authDatabasePath });
  try { await auth.setAdministrator(credentials.username, credentials.password); } finally { auth.close(); }
  child = fork(new URL('../server/index.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {
    HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), BATON_DESKTOP_PORT: '0', BATON_BOOTSTRAP_TOKEN: randomBytes(32).toString('hex'),
    BATON_DESKTOP_CONTROL_ROOT: paths.controlRoot, BATON_WORKSPACE_ROOT: paths.workspaceRoot, BATON_LOG_DIR: join(home, 'logs'),
  } });
  const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
  const origin = 'http://127.0.0.1:' + ready.port;
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  return { origin, headers, cookie, runId };
}

/** Substitute raw path segments and give conditional routes their matching query. */
function probePath({ path, query }, runId) {
  const samples = { runId, deviceId: 'a'.repeat(32), provider: 'github', kind: 'apns', channel: 'messages' };
  const url = path === '*' ? '/api/unknown' : path.replace(/:(\w+)(?:\(([^)]+)\))?/g, (_, key, constraint) => {
    if (key === 'operation') return constraint === '[a-z_]+' ? 'fixture' : 'retry';
    return samples[key] || 'fixture';
  });
  return url + (query ? '?' + (query === 'page' ? 'page=1' : query) : '');
}

test('authenticated HTTP probes preserve every route response and special fallback', { timeout: 60000 }, async t => {
  const { origin, headers, cookie, runId } = await startFixture(t);
  for (const row of manifest) {
    const method = row.method === '*' ? 'PATCH' : row.method;
    const url = probePath(row, runId);
    const response = await fetch(origin + url, {
      method, headers: { ...headers, Cookie: cookie }, body: ['HEAD', 'GET', 'OPTIONS'].includes(method) ? undefined : '{}',
    });
    const key = method + ' ' + url;
    const streaming = response.headers.get('content-type')?.startsWith('text/event-stream');
    if (streaming) await response.body.cancel();
    const error = streaming || method === 'HEAD' || response.status < 400 ? undefined : (await response.json()).error;
    assert.equal(response.status, row.status, key);
    if (row.error) assert.equal(error, row.error, key);
    if (!streaming && !response.bodyUsed) await response.arrayBuffer();
  }
  t.diagnostic(`Compared ${manifest.length} authenticated method/path/query entries with the original dispatcher`);

  for (const [method, path, status, error] of [
    ['PATCH', '/api/tasks/fixture', 404, 'not_found'],
    ['OPTIONS', '/api/settings/notifications/unknown', 404, 'not_found'],
    ['OPTIONS', '/api/account/relay/unknown', 404, '未找到'],
    ['OPTIONS', '/api/phone/unknown', 400, '请先启用手机连接'],
    ['HEAD', '/api/runs/' + runId + '/working-directory/content', 404],
    ['GET', '/api/tasks/non.ascii/usage', 404, 'not_found'],
    ['DELETE', '/api/account/devices/' + 'A'.repeat(32), 404, 'not_found'],
    ['POST', '/api/agents/fixture/history/Invalid', 404, 'not_found'],
    ['GET', '/api/tasks/', 404, 'not_found'],
  ]) {
    const response = await fetch(origin + path, { method, headers: { ...headers, Cookie: cookie } });
    assert.equal(response.status, status, method + ' ' + path);
    if (error) assert.equal((await response.json()).error, error);
  }
  for (const [method, path] of [['GET', '/api/tasks'], ['POST', '/api/communications'], ['DELETE', '/api/account/devices/' + 'a'.repeat(32)]]) {
    const response = await fetch(origin + path, { method, headers });
    assert.equal(response.status, 401, method + ' ' + path);
    assert.equal((await response.json()).error, 'authentication_required');
  }
  t.diagnostic('Authenticated fallbacks and unauthenticated directory, communication and account requests checked');
});

test('route table matches the ordered legacy inventory', async t => {
  const { routeManifest } = await import('../server/http/routes.mjs');
  const expected = manifest.map(({ status, error, ...declaration }) => declaration);
  assert.deepEqual(routeManifest, expected);
  t.diagnostic(`Matched all ${expected.length} method, path and query declarations in order`);
});

test('parameter matching preserves raw segments, method order and character constraints', async t => {
  const { createRouter } = await import('../server/http/router.mjs');
  const seen = [];
  const { dispatch } = createRouter([{
    routes: [
      { method: 'GET', path: '/api/items/status', handler: () => seen.push('status') },
      { method: 'GET', path: '/api/items/:id', handler: ({ params }) => seen.push(params.id) },
      { method: 'PUT', path: '/api/items/:id([a-z_]+)', handler: ({ params }) => seen.push(params.id) },
    ],
  }]);
  const invoke = (method, pathname) => dispatch({ request: { method }, pathname, searchParams: new URLSearchParams(), context: {} });
  assert.equal(await invoke('GET', '/api/items/status'), true);
  assert.equal(await invoke('GET', '/api/items/a%2Fb'), true);
  assert.equal(await invoke('PUT', '/api/items/a_b'), true);
  for (const [method, path] of [['POST', '/api/items/status'], ['PUT', '/api/items/A'], ['GET', '/api/items/'], ['GET', '/api/items/a/b']]) {
    assert.equal(await invoke(method, path), false);
  }
  assert.deepEqual(seen, ['status', 'a%2Fb', 'a_b']);
  t.diagnostic('Exact precedence, encoded slash, constrained segment and unmatched requests checked');
});
