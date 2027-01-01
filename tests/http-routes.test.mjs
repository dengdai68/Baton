// Exercise the desktop authentication boundary and every legacy route against disposable state.
import assert from 'node:assert/strict';
import test from 'node:test';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createAuth } from '../server/auth.mjs';
import { desktopServiceStoragePaths } from '../server/data-home.mjs';
import { createCatalogFixtureStore } from './fixture-store.mjs';

import { provisionWorkspace } from '../server/workspace-config.mjs';
import { deviceApiAllowed } from '../server/workspace-http.mjs';
import { routeManifest } from '../server/http/routes.mjs';
import { validateInput as cliValidate } from '../cli/client.mjs';
import { auth as authContracts } from '../client/contracts/auth.mjs';
import { validateInput } from '../client/contracts/validate.mjs';

const manifest = JSON.parse(await readFile(new URL('./fixtures/http-routes.json', import.meta.url)));

/** Use a terminal Run so the write-accounting lookup succeeds without scheduling a Provider. */
async function startFixture(t, withPhone = false, environment = {}) {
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
  let direct;
  if (withPhone) {
    const portProbe = createServer().listen(0, '127.0.0.1');
    await once(portProbe, 'listening');
    const port = portProbe.address().port;
    await new Promise(done => portProbe.close(done));
    direct = 'http://127.0.0.1:' + port;
    await chmod(paths.controlRoot, 0o700);
    provisionWorkspace(paths.controlRoot, {mode: 'local', origin: direct, port});
  }
  child = fork(new URL('../server/index.mjs', import.meta.url), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: {
    HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), BATON_DESKTOP_PORT: '0', BATON_BOOTSTRAP_TOKEN: randomBytes(32).toString('hex'),
    BATON_DESKTOP_CONTROL_ROOT: paths.controlRoot, BATON_WORKSPACE_ROOT: paths.workspaceRoot, BATON_LOG_DIR: join(home, 'logs'), ...environment,
  } });
  const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(30000) });
  const origin = 'http://127.0.0.1:' + ready.port;
  const headers = { Origin: origin, 'Content-Type': 'application/json' };
  const login = await fetch(origin + '/api/auth/login', { method: 'POST', headers, body: JSON.stringify(credentials) });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  let phone;
  if (direct) {
    const session = await fetch(direct + '/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({name: credentials.username, password: credentials.password, bearer: true}) });
    assert.equal(session.status, 200);
    const { token } = await session.json();
    phone = { origin: direct, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } };
  }
  return { origin, headers, cookie, runId, phone, root:paths.controlRoot, logs: join(home, 'logs') };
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
  const expected = manifest.map(({ status, error, ...declaration }) => declaration);
  assert.deepEqual(routeManifest.map(({ contract, ...route }) => route), expected);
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

/** Construct the smallest structurally valid object so each mutation reaches its intended rule. */
function contractExample(schema) {
  if (schema.enum) return schema.enum[0];
  if (schema.type === 'object') {
    const keys = schema.required?.length ? schema.required : Object.keys(schema.properties).slice(0, schema.minProperties || 0);
    return Object.fromEntries(keys.map(key => [key, contractExample(schema.properties[key])]));
  }
  if (schema.type === 'array') return Array.from({length: schema.minItems || 0}, () => contractExample(schema.items));
  if (schema.type === 'boolean') return false;
  if (['number', 'integer'].includes(schema.type)) return schema.minimum ?? 1;
  return 'fixturevalue'.repeat(1 + Math.ceil((schema.minLength || 0) / 12));
}

/** Exercise applicable field rules, including constraints inside arrays of objects. */
function invalidBodies(schema) {
  const example = contractExample(schema);
  const cases = [null, { ...example, unexpectedPrivateKey: true }];
  for (const key of schema.required || []) {
    const missing = { ...example };
    delete missing[key];
    cases.push(missing);
  }
  if (schema.minProperties) cases.push({});
  for (const [key, field] of Object.entries(schema.properties)) {
    cases.push({ ...example, [key]: field.type === 'boolean' ? 123 : false });
    if (field.maxLength) cases.push({ ...example, [key]: 'x'.repeat(field.maxLength + 1) });
    if (field.enum) cases.push({ ...example, [key]: typeof field.enum[0] === 'number' ? -1 : 'invalid' });
    if (field.type === 'array') {
      if (field.items.type === 'object') {
        for (const value of invalidBodies(field.items)) cases.push({ ...example, [key]: [value] });
      } else if (field.items.maxLength) cases.push({ ...example, [key]: ['x'.repeat(field.items.maxLength + 1)] });
      if (field.maxItems) cases.push({ ...example, [key]: Array.from({length: field.maxItems + 1}, (_, i) => String(i)) });
    }
  }
  return cases;
}

/** Compare each public response with the actual CLI validator and check that private input never appears. */
async function expectRejection(target, method, path, body, issue) {
  const response = await fetch(target.origin + path, { method, headers: target.headers, body: JSON.stringify(body) });
  assert.equal(response.status, 400, method + ' ' + path + ' ' + issue.path);
  if (method !== 'HEAD') assert.deepEqual(await response.json(), { error: issue.message, field: issue.path }, method + ' ' + path);
}

test('all contracted routes reject invalid input before dispatch on desktop and authorized direct devices', { timeout: 90000 }, async t => {
  const {origin, headers, cookie, runId, phone} = await startFixture(t, true);
  const desktop = {origin, headers: {...headers, Cookie: cookie}};
  const counts = {writes: 0, reads: 0, desktop: 0, phone: 0};
  const routes = [...routeManifest, ...['login', 'logout'].map(op => ({method: 'POST', path: '/api/auth/' + op, contract: authContracts[op]}))];
  for (const row of routes.filter(route => route.contract)) {
    const path = probePath(row, runId);
    const url = new URL(path, origin);
    const read = ['GET', 'HEAD'].includes(row.method);
    const targets = [desktop];
    if (row.path === '/api/auth/logout' || deviceApiAllowed(row.method, url.pathname)) targets.push(phone);
    const verify = async (input, schema, name, location, body) => {
      const issue = validateInput(input, schema, name);
      assert.ok(issue, row.method + ' ' + row.path + ' invalid ' + name);
      assert.throws(() => cliValidate(input, schema, name), {message: issue.message});
      for (const target of targets) {
        await expectRejection(target, row.method, location, body, issue);
        counts[target === phone ? 'phone' : 'desktop']++;
      }
    };
    if (!read) {
      counts.writes++;
      for (const value of invalidBodies(row.contract.body)) await verify(value, row.contract.body, 'input', path, value);
      await verify({unexpectedPrivateKey: 'x'}, row.contract.query, 'query', path + '?unexpectedPrivateKey=x', contractExample(row.contract.body));
    } else {
      counts.reads++;
      const schema = row.contract.query;
      const valid = { ...contractExample(schema), ...Object.fromEntries(url.searchParams) };
      const invalid = [{...valid, unexpectedPrivateKey: 'x'}];
      for (const [key, field] of Object.entries(schema.properties)) {
        if (field.type !== 'string' || field.enum || field.pattern) invalid.push({...valid, [key]: 'invalid!'});
        if (field.maxLength) invalid.push({...valid, [key]: 'x'.repeat(field.maxLength + 1)});
      }
      const repeated = Object.keys(schema.properties).find(key => !row.query?.startsWith(key + '='));
      if (repeated) {
        const params = new URLSearchParams(valid);
        params.set(repeated, '1');
        params.append(repeated, '1');
        const typed = {...valid, [repeated]: []};
        if (typed.page === '1') typed.page = 1;
        if (typed.media === '1') typed.media = true;
        await verify(typed, schema, 'query', url.pathname + '?' + params);
      }
      for (const values of invalid) {
        // A present selector chooses the route even when the selector itself has the wrong type.
        const typed = { ...values };
        if (typed.page === '1') typed.page = 1;
        if (typed.media === '1') typed.media = true;
        const location = url.pathname + '?' + new URLSearchParams(values);
        if (row.query === 'media=1' && values.media !== '1') continue;
        await verify(typed, schema, 'query', location);
      }
    }
  }
  assert.ok(counts.writes > 50 && counts.reads > 45);
  const denied = await fetch(phone.origin + '/api/agents', {method: 'POST', headers: phone.headers, body: '{"unknown":1}'});
  assert.equal(denied.status, 403);
  t.diagnostic(JSON.stringify(counts));
});

test('an unrelated task deletion permits validation on a missing Run while locking its own Run', async t => {
  const { checkTaskDeletion } = await import('../server/http/routes/tasks.mjs');
  const app = { taskDeletionLocks: new Set(['deleting']), store: { hasRun: id => id === 'locked', getRun: () => ({taskId: 'deleting'}) } };
  const invoke = id => checkTaskDeletion({app, request: {method: 'POST'}, pathname: '/api/runs/' + id + '/messages'});
  assert.doesNotThrow(() => invoke('unknown'));
  assert.throws(() => invoke('locked'), /任务正在删除/);
  t.diagnostic('Unrelated Run reached its normal input boundary; the deleting task kept its lock');
});

/** Read every diagnostic record the forked service has written so far. */
async function diagnosticRecords(directory) {
  const names = (await readdir(directory).catch(() => [])).filter(name => name.endsWith('.jsonl'));
  const text = (await Promise.all(names.map(name => readFile(join(directory, name), 'utf8')))).join('');
  return { text, records: text.split('\n').filter(Boolean).map(line => JSON.parse(line)) };
}

/** The service writes diagnostics through a worker: poll until the expected record arrives. */
async function waitForDiagnostic(directory, match) {
  const deadline = Date.now() + 10000;
  while (true) {
    const log = await diagnosticRecords(directory);
    const record = log.records.find(match);
    if (record) return { record, ...log };
    if (Date.now() > deadline) throw new Error('diagnostic record not written: ' + log.records.map(item => item.event).join(', '));
    await new Promise(done => setTimeout(done, 50));
  }
}

test('slow requests log route, query names, status, time and bytes but never query values', { timeout: 60000 }, async t => {
  const { origin, headers, cookie, logs } = await startFixture(t, false, { BATON_SLOW_REQUEST_MS: '0' });
  const response = await fetch(origin + '/api/tasks?page=1&search=PRIVATE_SEARCH_TERM', { headers: { ...headers, Cookie: cookie } });
  const body = await response.text();
  assert.equal(response.status, 200);
  const { record, text } = await waitForDiagnostic(logs, item => item.event === 'http.request_slow' && item.pathname === '/api/tasks');
  t.diagnostic(`threshold 0 logged ${JSON.stringify({ method: record.method, pathname: record.pathname, queryKeys: record.queryKeys, status: record.status, elapsedMs: record.elapsedMs, responseBytes: record.responseBytes })}`);
  assert.equal(record.method, 'GET');
  assert.deepEqual(record.queryKeys, ['page', 'search']);
  assert.equal(record.status, 200);
  assert.equal(record.remote, false);
  assert.equal(record.thresholdMs, 0);
  assert.ok(Number.isInteger(record.elapsedMs) && record.elapsedMs >= 0);
  assert.ok(record.responseBytes >= Buffer.byteLength(body), 'response size includes the body sent');
  assert.doesNotMatch(text, /PRIVATE_SEARCH_TERM/, 'query values never reach the diagnostic log');
});

test('an invalid slow-request threshold is reported and the 500 ms default applies', { timeout: 60000 }, async t => {
  const { origin, headers, cookie, logs } = await startFixture(t, false, { BATON_SLOW_REQUEST_MS: 'fast' });
  assert.equal((await fetch(origin + '/api/tasks?page=1', { headers: { ...headers, Cookie: cookie } })).status, 200);
  const { record, records } = await waitForDiagnostic(logs, item => item.event === 'http.slow_request_threshold_invalid');
  t.diagnostic(`invalid threshold reported as ${JSON.stringify({ configured: record.configured, thresholdMs: record.thresholdMs })}`);
  assert.equal(record.configured, 'fast');
  assert.equal(record.thresholdMs, 500);
  // A loaded machine may still log a genuinely slow request, but only at the default threshold.
  for (const slow of records.filter(item => item.event === 'http.request_slow')) {
    assert.equal(slow.thresholdMs, 500);
    assert.ok(slow.elapsedMs >= 500);
  }
});

test('employee memory administration stays outside paired phones',()=>{
  for(const method of ['GET','PUT','DELETE']){
    const path='/api/agents/employee/memories'+(method==='GET'?'':'/'+'a'.repeat(64));
    assert.equal(deviceApiAllowed(method,path,'mobile'),false);
    assert.equal(deviceApiAllowed(method,path,'desktop'),true);
  }
});

test('mobile crash delivery validates installation, fields and duplicate IDs', async t => {
  const {phone:device,root}=await startFixture(t,true);
  const phone=(path,method='GET',data)=>fetch(device.origin+path,{method,headers:device.headers,body:JSON.stringify(data)});
  const crashPath='/api/devices/current/crashes';
  const report={installationId:(await (await phone('/api/bootstrap?view=shell')).json()).installationId,
    id:'1760000000000-abcd',platform:'ios',version:'1.1.4',reason:'js:TypeError 1:42',actions:['1760000000000 open task']};
  for(const invalid of [{reason:'ios:Example_PRIVATE_564321'},{reason:'ios:Custom:Error'},{installationId:'other'},{actions:['private text']},{token:'secret'}])
    assert.equal((await phone(crashPath,'POST',{...report,...invalid})).status,400);
  for(let i=0;i<2;i++) assert.deepEqual(await (await phone(crashPath,'POST',report)).json(),{id:report.id});
  assert.equal(JSON.parse(await readFile(join(root,'mobile-crashes.json'),'utf8')).length,1);
  const persisted=JSON.parse(await readFile(join(root,'mobile-crashes.json'),'utf8'));
  assert.equal(persisted[0].reason,'js:TypeError');
  for(const reason of ['ios:NSException','ios:NSRangeException frame:12','ios:NSInvalidArgumentException']){
    const id='1760000000000-'+reason.length;
    assert.deepEqual(await (await phone(crashPath,'POST',{...report,id,reason})).json(),{id});
  }
});

test('phone uploads a task input, Mac reopens the draft, and removal revokes the download', async t => {
  const {origin, headers, cookie, phone, runId} = await startFixture(t, true);
  const bytes = Buffer.from([0, 127, 128, 255]);
  const upload = await fetch(phone.origin + '/api/tasks/attachments?name=sample.bin', {
    method: 'POST', headers: {...phone.headers, 'Content-Type':'application/octet-stream'}, body: bytes
  });
  assert.equal(upload.status, 201);
  const {attachment} = await upload.json();
  const draft = {title:'手机输入',objective:'读取材料',memberAgentIds:['agent_analyst'],managerAgentId:'agent_analyst',attachmentIds:[attachment.id]};
  const create = () => fetch(phone.origin + '/api/tasks', {method:'POST',headers:phone.headers,body:JSON.stringify(draft)});
  const saved = await create();
  assert.equal(saved.status,201);
  const {task} = await saved.json();
  const path = '/api/tasks/' + task.id;
  const file = path + '/attachments/' + attachment.id;
  const desktop = (url,init={}) => fetch(origin+url,{headers:{...headers,Cookie:cookie}, ...init});
  assert.equal((await (await desktop(path)).json()).task.attachments[0].name, 'sample.bin');
  assert.deepEqual(Buffer.from(await (await desktop(file)).arrayBuffer()),bytes);
  assert.equal((await create()).status,400);
  assert.equal((await desktop('/api/runs/'+runId+'/attachments/'+attachment.id)).status,400);
  assert.equal((await desktop(path,{method:'PUT',body:JSON.stringify({attachmentIds:[]})})).status,200);
  assert.equal((await fetch(phone.origin+file,{headers:phone.headers})).status,400);
});

test('paired devices can preview flowcharts only through the dedicated POST', () => {
  for (const scope of ['mobile','desktop']) {
    assert.equal(deviceApiAllowed('POST','/api/markdown/flowcharts',scope), true);
    assert.equal(deviceApiAllowed('GET','/api/markdown/flowcharts',scope), false);
    assert.equal(deviceApiAllowed('POST','/api/markdown/other',scope), false);
  }
});
