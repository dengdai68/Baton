import test from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, rm, readFile, writeFile, access, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import { createCatalogFixtureStore } from "./fixture-store.mjs";
import { startHttpService } from "./fixtures/http-service.mjs";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../server/auth.mjs";
import { createConfigurationStore } from '../server/configuration-store.mjs';

for (const corrupt of [false,true]) test(`login and configuration do not depend on ${corrupt?'a corrupt':'an unopened'} business database`,async t=>{
  const {fork}=await import('node:child_process'),{randomBytes}=await import('node:crypto');
  const root=await mkdtemp(join(tmpdir(),'af-auth-first-')),databasePath=join(root,'business.sqlite'),controlRoot=join(root,'control');
  const configuration=createConfigurationStore({directory:controlRoot,databasePath});
  configuration.stage({extensionCatalog:[{id:'p',kind:'plugin',name:'Installed plugin',createdAt:'2026-01-01'},{id:'m',kind:'mcp',name:'Installed tools',createdAt:'2026-01-01'}]});configuration.commit();
  if(corrupt)await writeFile(databasePath,'intentionally invalid isolated SQLite fixture');
  const token=randomBytes(32).toString('hex');
  const child=fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','pipe','ipc'],env:{...process.env,HOME:root,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:token,BATON_DESKTOP_CONTROL_ROOT:controlRoot,BATON_DB_PATH:databasePath,BATON_AUTH_DB_PATH:join(controlRoot,'auth.sqlite'),BATON_RUN_FILES_ROOT:join(root,'records'),BATON_RUNTIME_CONFIG_ROOT:join(controlRoot,'runtime'),BATON_WORKSPACE_ROOT:join(root,'work')}});
  let stderr='';child.stderr.on('data',chunk=>{stderr+=chunk});
  t.after(async()=>{if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}await rm(root,{recursive:true,force:true});});
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('startup timeout '+stderr)),Number(process.env.BATON_TEST_STARTUP_TIMEOUT_MS||30000));child.once('message',value=>{clearTimeout(timer);resolve(value)});child.once('exit',code=>{clearTimeout(timer);reject(Error('exit '+code+' '+stderr))});});
  const origin='http://127.0.0.1:'+ready.port;
  assert.equal((await fetch(origin+'/api/health')).status,200);
  assert.equal((await fetch(origin+'/api/tasks?page=1')).status,401);
  const setup=await fetch(origin+'/setup',{redirect:'manual',headers:{'X-Baton-Bootstrap':token}});
  const bootstrapCookie=setup.headers.get('set-cookie').split(';')[0];
  const login=await fetch(origin+'/api/auth/bootstrap',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:bootstrapCookie},body:JSON.stringify({username:'fixture-admin',password:'Disposable-startup-test-519'})});
  assert.equal(login.status,201,await login.text());
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const get=path=>fetch(origin+path,{headers:{Cookie:cookie}});
  assert.equal((await get('/api/auth/session')).status,200);
  assert.equal((await (await get('/api/bootstrap?view=connection')).json()).businessReady,false);
  assert.equal((await (await get('/api/settings/workspace')).json()).workspaceRoot,join(root,'work'));
  assert.equal((await (await get('/api/runtime/marketplace?page=1')).json()).plugins[0].id,'p');
  assert.equal((await (await get('/api/runtime/mcp-marketplace?page=1')).json()).entries[0].id,'m');
  if(!corrupt) {
    const usage = await get('/api/settings/storage');
    assert.equal(usage.status,200); assert.equal((await usage.json()).items.find(row=>row.id==='database').bytes,0);
    await assert.rejects(access(databasePath),{code:'ENOENT'});
    t.diagnostic('fresh storage measurement left the business database unopened');
  }
  const business=await get('/api/tasks?page=1');assert.equal(business.status,corrupt?503:200);
  if(corrupt){assert.match((await business.json()).error,/业务数据未就绪/);assert.equal(await readFile(databasePath,'utf8'),'intentionally invalid isolated SQLite fixture');}
  else assert.equal((await (await get('/api/bootstrap?view=connection')).json()).businessReady,true);
  assert.equal((await get('/api/auth/session')).status,200);assert.equal((await get('/api/health')).status,200);
  assert.equal((await get('/api/settings/workspace')).status,200);
  assert.equal((await (await get('/api/runtime/mcp-marketplace?page=1')).json()).entries[0].id,'m');
});

test("local service requires an owning client before opening storage", async () => {
  const {execFile}=await import("node:child_process");
  const {promisify}=await import("node:util");
  await assert.rejects(promisify(execFile)(process.execPath,["server/index.mjs"],{env:{...process.env,BATON_BOOTSTRAP_TOKEN:"",HOST:"0.0.0.0",PORT:"4310"}}),error=>error.code===1 && /只能由 Baton 客户端启动/.test(error.stderr));
});

test("owned service binds only its random loopback origin and exits with the owner", async t => {
  const {fork}=await import('node:child_process');
  const {randomBytes}=await import('node:crypto');
  const root=await mkdtemp(join(tmpdir(),'af-owned-service-'));
  const child=fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','pipe','ipc'],env:{...process.env,HOME:root,HOST:'0.0.0.0',PORT:'4310',BATON_PUBLIC_ORIGIN:'https://unused.invalid',BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:randomBytes(32).toString('hex'),BATON_DB_PATH:join(root,'state.sqlite'),BATON_AUTH_DB_PATH:join(root,'auth.sqlite'),BATON_RUN_FILES_ROOT:join(root,'runs'),BATON_RUNTIME_CONFIG_ROOT:join(root,'runtime'),BATON_WORKSPACE_ROOT:join(root,'work') }});
  t.after(()=>{child.kill();return rm(root,{recursive:true,force:true});});
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('owned startup timeout')),Number(process.env.BATON_TEST_STARTUP_TIMEOUT_MS||30000));child.once('message',value=>{clearTimeout(timer);resolve(value)});child.once('exit',code=>{clearTimeout(timer);reject(Error('unexpected exit '+code))});});
  const origin='http://127.0.0.1:'+ready.port;
  assert.equal(ready.type,'baton-ready');assert.ok(ready.port>0);
  assert.equal((await fetch(origin+'/api/health')).status,200);
  assert.match(await (await fetch(origin+'/login')).text(),/baton-desktop-style/);
  const rejected=await fetch(origin+'/api/auth/login',{method:'POST',headers:{Origin:'https://unused.invalid','Content-Type':'application/json'},body:'{}'});assert.equal(rejected.status,403);
  const exited=new Promise(resolve=>child.once('exit',resolve));child.disconnect();
  assert.equal(await exited,143);
});

test("omitted origins allow offline setup but deny every HTTP host", async t => {
  const root=await mkdtemp(join(tmpdir(),'af-deny-origin-'));
  const auth=createAuth({databasePath:join(root,'auth.sqlite')});
  const server=createServer((req,res)=>{void auth.guard(req,res,new URL(req.url,'http://localhost'));});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{await new Promise(resolve=>server.close(resolve));auth.close();await rm(root,{recursive:true,force:true});});
  await auth.setAdministrator('fixture-admin','Disposable-only-setup-519');
  const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/auth/session');
  assert.equal(response.status,403);
});

test("authentication gates real HTTP, persists revocable sessions and never stores passwords/tokens", async () => {
  const root = await mkdtemp(join(tmpdir(), "baton-auth-test-")), databasePath = join(root, "auth.sqlite");
  let clock = Date.now(), auth;
  const server = createServer(async (req, res) => {
    try { if (await auth.guard(req, res, new URL(req.url, "http://localhost"))) return; res.writeHead(200); res.end("protected-resource"); }
    catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  auth = createAuth({ databasePath, origins:[origin], now:() => clock });
  const get = (path, cookie) => fetch(origin + path, { redirect:"manual", headers: cookie ? { Cookie:cookie } : {} });
  const post = (path, body, cookie, requestOrigin = origin) => fetch(origin + path, { method:"POST", headers:{"Content-Type":"application/json", Origin:requestOrigin, ...(cookie ? {Cookie:cookie} : {})}, body:JSON.stringify(body) });
  const password = "Test-only-not-production-1937";
  try {
    for (const path of ["/", "/tasks", "/runs/example", "/manual/data-model", "/app.js", "/login.html"]) {
      const res = await get(path); assert.equal(res.status, 303); assert.ok(res.headers.get("location").startsWith("/login?next="));
    }
    for (const path of ["/api/bootstrap", "/api/runs/example/events", "/api/runs/example/artifacts/a/raw", "/api/auth/session"]) assert.equal((await get(path)).status, 401);
    assert.equal((await get("/login")).status, 200);
    assert.equal((await get("/api/health")).status, 200);
    assert.deepEqual(await (await get("/api/auth/bootstrap-status")).json(), { available: false, configured: false });
    const unconfigured = await post("/api/auth/login", {username:"admin",password});
    assert.equal(unconfigured.status, 503);
    const setupMessage=(await unconfigured.json()).error;
    assert.match(setupMessage, /客户端.*重新连接.*首次设置/);
    assert.doesNotMatch(setupMessage,/项目目录|auth:setup/);
    await assert.rejects(auth.setAdministrator("admin", "short"));
    await auth.setAdministrator("admin", password);
    assert.deepEqual(await (await get("/api/auth/bootstrap-status")).json(), { available: false, configured: true });
    assert.equal((await post("/api/auth/login", {username:"other",password})).status, 401);
    assert.equal((await post("/api/auth/login", {username:"admin",password:"incorrect-password"})).status, 401);
    assert.equal((await post("/api/auth/login", {username:"admin",password}, null, "https://evil.example")).status, 403);
    const login = await post("/api/auth/login", {username:"admin",password});
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.match(login.headers.get("set-cookie"), /HttpOnly; SameSite=Strict; Max-Age=7776000/);
    assert.equal((await get("/api/bootstrap",cookie)).status, 200);
    assert.equal((await get("/api/bootstrap", "baton_session=invalid")).status, 401);
    const invalidHostStatus = await new Promise((resolve, reject) => {
      const request = httpRequest(origin + "/api/bootstrap", {headers:{Host:"evil.example",Cookie:cookie}}, response => { response.resume(); resolve(response.statusCode); });
      request.on("error",reject); request.end();
    });
    assert.equal(invalidHostStatus, 403);
    assert.equal((await fetch(origin + "/api/tasks", {method:"POST",headers:{Cookie:cookie,"Content-Type":"application/json"},body:"{}"})).status, 403);
    assert.equal((await post("/api/tasks", {}, cookie, "https://evil.example")).status, 403);
    assert.equal((await post("/api/tasks", {}, cookie)).status, 200);
    const stored = new DatabaseSync(databasePath);
    assert.notEqual(stored.prepare("SELECT password_hash FROM administrator").get().password_hash, password);
    assert.notEqual(stored.prepare("SELECT access_hash AS token_hash FROM token_sessions").get().token_hash, cookie.split("=")[1]);
    stored.close();
    auth.close(); auth = createAuth({databasePath,origins:[origin],now:() => clock});
    const before = await (await get("/api/auth/session",cookie)).json();
    clock += 60000;
    assert.equal((await (await get("/api/auth/session",cookie)).json()).expiresAt, before.expiresAt);
    assert.equal((await post("/api/auth/logout", {}, cookie)).status, 200);
    assert.equal((await get("/api/bootstrap",cookie)).status, 401);
    const login2 = await post("/api/auth/login",{username:"admin",password});
    const cookie2 = login2.headers.get("set-cookie").split(";")[0];
    const both = login2.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    clock += 3*86400000;
    const refreshed = await get('/api/auth/session',both);
    assert.equal(refreshed.status,200);
    const next = refreshed.headers.getSetCookie()[0].split(';')[0];
    const refreshOnly = login2.headers.getSetCookie()[1].split(';')[0];
    assert.equal((await get('/api/bootstrap',refreshOnly)).status,401);
    assert.equal((await get('/api/bootstrap',cookie+'; '+refreshOnly)).status,401);
    const retry = await get('/api/auth/session',both);
    assert.equal(retry.headers.getSetCookie()[0].split(';')[0],next);
    assert.notEqual(next,cookie2);
    assert.equal((await get('/api/bootstrap',cookie2)).status,401);
    assert.equal((await get('/api/bootstrap',next)).status,200);
    clock += 87*86400000;
    auth.close(); auth = createAuth({databasePath,origins:[origin],now:() => clock});
    assert.equal((await get('/api/auth/session',both)).status,401);
    const login3 = await post("/api/auth/login",{username:"admin",password});
    const cookie3 = login3.headers.get("set-cookie").split(";")[0];
    await auth.setAdministrator("admin",password + "reset");
    assert.equal((await get("/api/bootstrap",cookie3)).status, 401);
    for(let i=0;i<10;i++) assert.equal((await post("/api/auth/login",{username:"admin",password:"wrong-password"})).status,401);
    auth.close(); auth = createAuth({databasePath,origins:[origin],now:() => clock});
    assert.equal((await post("/api/auth/login",{username:"admin",password:password+"reset"})).status,429);
    clock += 15*60*1000;
    assert.equal((await post("/api/auth/login",{username:"admin",password:password+"reset"})).status,200);
  } finally { await new Promise(resolve => server.close(resolve)); auth.close(); await rm(root,{recursive:true,force:true}); }
});

test("reset setup requires password reauthentication and grants only the requesting browser", async () => {
  const root = await mkdtemp(join(tmpdir(), "af-reset-auth-")), databasePath = join(root, "auth.sqlite");
  let auth, clock = Date.now();
  const server = createServer(async (request, response) => {
    try {
      if (await auth.guard(request, response, new URL(request.url, "http://localhost"))) return;
      if (request.url === "/api/test-reset") {
        let body = ""; for await (const chunk of request) body += chunk;
        await auth.reauthenticate(request, JSON.parse(body).password);
        auth.close(); await rm(databasePath);
        auth = createAuth({ databasePath, origins: [origin], now: () => clock });
        auth.establishResetSetup(response, origin);
      }
      response.writeHead(200); response.end("ok");
    } catch (error) { response.writeHead(400); response.end(error.message); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  auth = createAuth({ databasePath, origins: [origin], now: () => clock });
  const post = (path, body, cookie = "") => fetch(origin + path, { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body) });
  const get = (path, cookie = "") => fetch(origin + path, { headers: { Cookie: cookie }, redirect: "manual" });
  const password = "Disposable-reset-auth-7391";
  try {
    await auth.setAdministrator("fixture", password);
    assert.throws(() => auth.establishResetSetup({ setHeader() {} }, origin), /无法创建/);
    const login = await post("/api/auth/login", { username: "fixture", password });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    assert.equal((await post("/api/test-reset", { password })).status, 401);
    assert.equal((await post("/api/test-reset", { password: "wrong" }, cookie)).status, 400);
    assert.equal(auth.configured(), true);
    const cleared = await post("/api/test-reset", { password }, cookie);
    assert.equal(cleared.status, 200);
    const setupCookie = cleared.headers.getSetCookie().find(value => value.startsWith("baton_bootstrap=")).split(";")[0];
    assert.equal((await get("/api/bootstrap", cookie)).status, 401);
    assert.equal((await get("/setup.html")).status, 404);
    assert.equal((await get("/setup.html", setupCookie)).status, 200);
    clock += 10 * 60 * 1000;
    assert.equal((await get("/setup.html", setupCookie)).status, 404);
    assert.equal(auth.configured(), false);
  } finally { await new Promise(resolve => server.close(resolve)); auth.close(); await rm(root, { recursive: true, force: true }); }
});

test("desktop bootstrap can create exactly one initial local administrator", async () => {
  const root = await mkdtemp(join(tmpdir(), "baton-auth-bootstrap-")), databasePath = join(root, "auth.sqlite"), secret = "a".repeat(64);
  let auth, clock = Date.now();
  const server = createServer(async (req, res) => {
    try { if (await auth.guard(req, res, new URL(req.url, "http://localhost"))) return; res.writeHead(200); res.end("bootstrap-page"); }
    catch { res.writeHead(500); res.end(); }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const get = (path, headers = {}) => fetch(origin + path, { redirect: "manual", headers });
  const post = (path, body, headers = {}) => fetch(origin + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: origin, ...headers }, body: JSON.stringify(body) });
  try {
    const options = { databasePath, origins: [origin], bootstrapToken: secret, now: () => clock };
    auth = createAuth(options);
    const status = await get("/api/auth/bootstrap-status");
    assert.deepEqual(await status.json(), { available: true, configured: false });
    assert.equal(await (await get("/setup")).status, 404);
    assert.equal(await (await get("/setup", { "X-Baton-Bootstrap": "b".repeat(64) })).status, 404);
    const openSetup = () => get("/setup", { "X-Baton-Bootstrap": secret });
    const previous = await openSetup();
    const previousCookie = previous.headers.get("set-cookie").split(";")[0];
    auth.close();
    auth = createAuth(options);
    assert.equal((await get("/setup.html", { Cookie: previousCookie })).status, 404);
    const handoff = await openSetup();
    assert.equal(handoff.status, 303);
    assert.equal(handoff.headers.get("location"), "/setup.html");
    const bootstrapCookie = handoff.headers.get("set-cookie").match(/baton_bootstrap=[a-f0-9]{64}/)[0];
    assert.notEqual(bootstrapCookie.split("=")[1], secret, "the Electron handoff secret must never be persisted as a browser cookie");
    assert.doesNotMatch(handoff.headers.get("set-cookie"), new RegExp(secret));
    assert.doesNotMatch(handoff.headers.get("set-cookie"), /Max-Age=|Expires=/i);
    clock += 7 * 24 * 60 * 60 * 1000;
    assert.equal(await (await get("/setup.html", { Cookie: bootstrapCookie })).status, 200);
    assert.equal(await (await post("/api/auth/bootstrap", { username: "first-admin", password: "Bootstrap-password-1937" })).status, 404);
    assert.equal(await (await post("/api/auth/bootstrap", { username: "first-admin", password: "short" }, { Cookie: bootstrapCookie })).status, 400);
    const created = await post("/api/auth/bootstrap", { username: "first-admin", password: "Bootstrap-password-1937" }, { Cookie: bootstrapCookie });
    assert.equal(created.status, 201);
    const sessionCookie = created.headers.get("set-cookie").match(/baton_session=[a-f0-9]{64}/)[0];
    assert.ok(created.headers.get("set-cookie").includes("baton_bootstrap=;"));
    assert.equal((await get("/api/bootstrap", { Cookie: sessionCookie })).status, 200);
    assert.deepEqual(await (await get("/api/auth/bootstrap-status")).json(), { available: false, configured: true });
    assert.equal(await (await get("/setup", { "X-Baton-Bootstrap": secret })).status, 404);
    assert.equal(await (await post("/api/auth/bootstrap", { username: "attacker", password: "Bootstrap-password-1937" }, { Cookie: bootstrapCookie })).status, 404);
    const login = await post("/api/auth/login", { username: "first-admin", password: "Bootstrap-password-1937" });
    assert.equal(login.status, 200);
    const db = new DatabaseSync(databasePath);
    assert.equal(db.prepare("SELECT username FROM administrator").get().username, "first-admin");
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM administrator").get().count, 1);
    db.close();
  } finally { await new Promise(resolve => server.close(resolve)); auth?.close(); await rm(root, { recursive: true, force: true }); }
});

test("HTTP authentication precedes business routes and active content is sandboxed", async t => {
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jawAAAABJRU5ErkJggg==', 'base64');
  const { request, fixture: rawPath } = await startHttpService(t, async (paths) => {
    const store = createCatalogFixtureStore({
      databasePath: paths.databasePath,
      workspaceRoot: paths.workspaceRoot,
      configurationDirectory: paths.controlRoot
    });
    try {
      const task = store.createTask({
        title: 'Auth fixture',
        objective: 'Inspect a frozen image',
        managerAgentId: 'agent_analyst',
        memberAgentIds: ['agent_analyst']
      });
      const run = store.createRun(task.id),
        node = task.workflowSnapshot.nodes[0].id;
      const trace = store.createTrace(run.id, { workflowNodeId: node, agentId: run.manager.id });
      const storagePath = `runs/${run.id}/traces/${trace.id}/workspace/pixel.png`;
      const file = join(paths.runFilesRoot, storagePath);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, image);
      const saved = store.acceptNodeResult(run.id, node, trace.id, {}, [
        {
          name: 'pixel.png',
          mediaType: 'image/png',
          storagePath,
          bytes: image.length,
          sha256: createHash('sha256').update(image).digest('hex')
        }
      ]);
      store.completeTrace(trace.id);
      store.cancelRun(run.id, 'Auth fixture');
      return `/api/runs/${run.id}/artifacts/${saved.outputArtifactIds[0]}/raw`;
    } finally {
      store.close();
    }
  });
  const body = JSON.stringify({ name: 'Guarded role', prompt: 'Auth boundary fixture' });
  for (const [path, options] of [
    [rawPath, {}],
    ['/api/roles', { method: 'POST', body }]
  ]) {
    const denied = await request(path, { ...options, authenticated: false });
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
    assert.deepEqual(await denied.json(), { error: 'authentication_required' });
  }
  const roles = async () => (await (await request('/api/roles')).json()).roles.filter((role) => role.name === 'Guarded role');
  assert.deepEqual(await roles(), []);
  const created = await request('/api/roles', { method: 'POST', body });
  assert.equal(created.status, 201);
  const { role } = await created.json();
  assert.deepEqual(
    (await roles()).map((item) => item.id),
    [role.id],
    'exactly one authenticated command reached the Store'
  );
  const raw = await request(rawPath);
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('content-type'), 'image/png');
  assert.equal(raw.headers.get('content-security-policy'), "default-src 'none'; sandbox");
  assert.equal(raw.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(Buffer.from(await raw.arrayBuffer()), image);
  assert.equal((await request('/api/auth/logout', { method: 'POST', body: '{}' })).status, 200);
  assert.equal((await request(rawPath)).status, 401, 'the revoked session cannot read the same artifact');
  // An unreadable business store distinguishes the authentication gate from the shared readiness gate.
  const offline = await startHttpService(t, (paths) => writeFile(paths.databasePath, 'invalid isolated SQLite fixture'));
  const anonymous = await offline.request('/api/roles', { authenticated: false });
  assert.equal(anonymous.status, 401);
  assert.deepEqual(await anonymous.json(), { error: 'authentication_required' });
  const unavailable = await offline.request('/api/roles');
  assert.equal(unavailable.status, 503);
  assert.match((await unavailable.json()).error, /^业务数据未就绪/);
  t.diagnostic(
    'Authentication preceded business readiness; one signed-in command reached the Store and the PNG carried the sandbox policy.'
  );
  assert.match(await readFile(new URL("../web/login.js",import.meta.url),"utf8"), /password.value = ""/);
  const setup = await readFile(new URL("../web/setup.js", import.meta.url), "utf8");
  assert.match(setup, /password\.value = ""/);
  assert.match(setup, /confirmation\.value = ""/);
});

test("remote configuration requires exact HTTPS origins and sets Secure cookies", async () => {
  const root = await mkdtemp(join(tmpdir(), "baton-auth-secure-")), databasePath = join(root,"auth.sqlite");
  let auth;
  try {
    for (const origin of ["http://example.com", "https://example.com/path", "https://user:password@example.com"]) assert.throws(() => createAuth({databasePath,origins:[origin]}));
    auth = createAuth({databasePath,origins:["https://example.com", "http://127.0.0.1:4310", "http://localhost:4310"]});
    const password = "Secure-test-only-1937";
    await auth.setAdministrator("admin",password);
    const headers = {};
    const request = { method: "POST", headers: { host: "example.com", origin: "https://example.com", "content-type": "application/json" },
      socket: { remoteAddress: "127.0.0.1" } };
    // Give each request its own one-shot HTTP body stream.
    const incoming = body => Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), request);
    const response = {setHeader:(k,v)=>headers[k]=v,writeHead:status=>assert.equal(status,200),end:()=>{}};
    await auth.guard(incoming({ username: "admin", password }),response,new URL("https://example.com/api/auth/login"));
    assert.ok(headers["Set-Cookie"].every(value => value.endsWith("; Secure")));
    for (const host of ["127.0.0.1:4310", "localhost:4310"]) {
      request.headers.host = host; request.headers.origin = `http://${host}`;
      await auth.guard(incoming({ username: "admin", password }),response,new URL(`http://${host}/api/auth/login`));
      assert.ok(headers["Set-Cookie"].every(value => !value.includes("; Secure")));
      assert.ok(headers["Set-Cookie"].every(value => value.includes("HttpOnly; SameSite=Strict")));
      request.headers.cookie = headers["Set-Cookie"][0].split(";")[0];
      assert.ok(auth.session(request));
      await auth.guard(incoming({}),response,new URL(`http://${host}/api/auth/logout`));
      assert.equal(auth.session(request), null);
      assert.ok(headers["Set-Cookie"].every(value => value.includes("Max-Age=0")));
    }
    request.headers.host = "example.com"; request.headers.origin = "http://127.0.0.1:4310";
    await auth.guard(request,{...response,writeHead:status=>assert.equal(status,403)},new URL("https://example.com/api/auth/login"));
    request.headers.origin = "https://attacker.example";
    await auth.guard(request,{...response,writeHead:status=>assert.equal(status,403)},new URL("https://example.com/api/auth/login"));
  } finally { auth?.close(); await rm(root,{recursive:true,force:true}); }
});

test('CLI delegation requires a real parent login and ends on parent logout, reset and restart', async t => {
  const root = await mkdtemp(join(tmpdir(), 'af-cli-delegation-')), databasePath = join(root, 'auth.sqlite');
  let auth;
  const server = createServer(async (req, res) => {
    if (await auth.guard(req, res, new URL(req.url, 'http://localhost'))) return;
    res.writeHead(200); res.end('{}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const create = () => createAuth({databasePath, origins:[origin]}); auth = create();
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); auth.close(); await rm(root,{recursive:true,force:true}); });
  await auth.setAdministrator('delegate-user','Synthetic-parent-password');
  const request = (path, cookie, body) => fetch(origin + path, { method: body ? 'POST' : 'GET', headers:{Origin:origin, 'Content-Type':'application/json', ...(cookie ? {Cookie:cookie} : {})}, ...(body ? {body:JSON.stringify(body)} : {}) });
  assert.equal((await request('/api/auth/cli-session',null,{})).status,401);
  const login = async () => (await request('/api/auth/login',null,{username:'delegate-user',password:'Synthetic-parent-password'})).headers.get('set-cookie').split(';')[0];
  let parent = await login();
  const issue = async () => (await request('/api/auth/cli-session',parent,{})).json();
  const first = await issue(); assert.notEqual(first.cookie,parent);
  assert.equal((await issue()).cookie,first.cookie,'renewal reuses the same parent delegation');
  assert.equal((await request('/api/auth/session',first.cookie)).status,200);
  assert.equal((await request('/api/auth/cli-session',first.cookie,{})).status,403,'no delegation chains');
  await request('/api/auth/logout',parent,{});
  assert.equal((await request('/api/auth/session',first.cookie)).status,401);
  parent = await login(); const second = await issue();
  auth.close(); auth = create();
  assert.equal((await request('/api/auth/session',parent)).status,200,'persistent parent remains valid');
  assert.equal((await request('/api/auth/session',second.cookie)).status,401,'ephemeral child does not survive restart');
  const third = await issue(); await auth.setAdministrator('delegate-user','Synthetic-reset-password');
  assert.equal((await request('/api/auth/session',third.cookie)).status,401);
});

test('task message request IDs survive real authenticated HTTP and CLI retries without duplicate work', async t => {
  const {fork,spawn}=await import('node:child_process'),{randomBytes}=await import('node:crypto');
  const {createFixtureStore}=await import('./fixture-store.mjs');
  const root=await mkdtemp(join(tmpdir(),'af-http-message-id-')),controlRoot=join(root,'control'),databasePath=join(root,'state.sqlite');
  const store=createFixtureStore({databasePath,configurationDirectory:controlRoot,workspaceRoot:join(root,'work')});
  const run=store.createRun(store.listTasks()[0].id);
  for(const recipientAgentId of ['agent_analyst','agent_designer','agent_tester'])store.enqueueDispatch(run.id,{recipientAgentId,workflowNodeId:'requirements',purpose:'node',messageIds:[]});
  const claims=Array.from({length:3},()=>store.claimDispatch(run.id));
  const questions=claims.map((delivery,index)=>store.askQuestion(delivery.id,{audience:'human',question:`隔离问题 ${index}`}));
  store.close();
  const token=randomBytes(32).toString('hex'),env={...process.env,HOME:root,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:token,BATON_DESKTOP_CONTROL_ROOT:controlRoot,BATON_DB_PATH:databasePath,BATON_AUTH_DB_PATH:join(controlRoot,'auth.sqlite'),BATON_RUN_FILES_ROOT:join(root,'records'),BATON_RUNTIME_CONFIG_ROOT:join(controlRoot,'runtime'),BATON_WORKSPACE_ROOT:join(root,'work')};
  const child=fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','pipe','ipc'],env});let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  t.after(async()=>{if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}await rm(root,{recursive:true,force:true});});
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('startup timeout '+stderr)),Number(process.env.BATON_TEST_STARTUP_TIMEOUT_MS||30000));child.once('message',value=>{clearTimeout(timer);resolve(value)});child.once('exit',code=>{clearTimeout(timer);reject(Error('exit '+code+' '+stderr))});});
  const origin='http://127.0.0.1:'+ready.port;
  assert.equal((await fetch(origin+'/api/health')).status,200);
  const endpoint=join(root,'endpoint.json'),session=join(root,'cli-session.json');await writeFile(endpoint,JSON.stringify({origin,instanceId:ready.instanceId}),{mode:0o600});
  const setup=await fetch(origin+'/setup',{redirect:'manual',headers:{'X-Baton-Bootstrap':token}});
  const bootstrap=await fetch(origin+'/api/auth/bootstrap',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:setup.headers.get('set-cookie').split(';')[0]},body:JSON.stringify({username:'fixture-admin',password:'Disposable-message-test-519'})});assert.equal(bootstrap.status,201);
  const cookie=bootstrap.headers.get('set-cookie').split(';')[0];
  const request=(path,body)=>fetch(origin+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const path=`/api/runs/${run.id}/messages`,command={content:'精确回答',replyToMessageId:questions[0].id,clientRequestId:'request-http-original'};
  assert.equal((await fetch(origin+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(command)})).status,401);
  const firstResponse=await request(path,command);assert.equal(firstResponse.status,201,await firstResponse.clone().text());const first=await firstResponse.json();assert.equal(first.replayed,false);
  const before=await (await request(`/api/runs/${run.id}/workspace?view=compact`)).json();
  for(const response of await Promise.all([request(path,command),request(path,command)])){assert.equal(response.status,201);const replay=await response.json();assert.equal(replay.message.id,first.message.id);assert.equal(replay.replayed,true);}
  assert.equal((await request(path,{...command,content:'不同回答'})).status,409);
  assert.equal((await request(path,{...command,clientRequestId:'invalid/id'})).status,400);
  const after=await (await request(`/api/runs/${run.id}/workspace?view=compact`)).json();assert.deepEqual(after.dispatches,before.dispatches);assert.equal(after.pendingQuestions.length,2);assert.equal(after.traces.length,0,'waiting questions prevent any Provider call');
  const page=await (await request(`/api/runs/${run.id}/collaboration?limit=100`)).json();assert.equal(page.items.filter(item=>item.clientRequestId===command.clientRequestId).length,1);
  const cli=async(args,value)=>{const process=spawn(globalThis.process.execPath,[new URL('../cli/main.mjs',import.meta.url).pathname,...args,'--endpoint-file',endpoint,'--session-file',session,'--json'],{env,stdio:['pipe','pipe','pipe']});let stdout='',errors='';process.stdout.on('data',chunk=>stdout+=chunk);process.stderr.on('data',chunk=>errors+=chunk);process.stdin.end(value);const code=await new Promise(resolve=>process.once('exit',resolve));return {code,value:JSON.parse(stdout),errors};};
  const login=await cli(['auth','login','--username','fixture-admin','--password-stdin'],'Disposable-message-test-519\n');assert.equal(login.code,0,login.errors);
  const args=['tasks','reply',run.taskId,'--run',run.id,'--file','-','--client-request-id','request-cli-original'];
  const input=JSON.stringify({content:'CLI 精确回答',replyToMessageId:questions[1].id});
  const sent=await cli(args,input);assert.equal(sent.code,0,JSON.stringify(sent.value));assert.equal(sent.value.data.replayed,false);
  const retried=await cli(args,input);assert.equal(retried.code,0,JSON.stringify(retried.value));assert.equal(retried.value.data.replayed,true);assert.equal(retried.value.data.message.id,sent.value.data.message.id);
  const conflict=await cli(args,JSON.stringify({content:'已修改',replyToMessageId:questions[1].id}));assert.equal(conflict.code,4);assert.equal(conflict.value.ok,false);
  const final=await (await request(`/api/runs/${run.id}/workspace?view=compact`)).json();assert.equal(final.pendingQuestions.length,1);assert.equal(final.traces.length,0);
});

test('manual plugin updates share authenticated App/CLI commands and reject retired settings',async t=>{
  const {fork,spawn}=await import('node:child_process'),{randomBytes}=await import('node:crypto');
  const root=await mkdtemp(join(tmpdir(),'af-manual-plugins-http-')),controlRoot=join(root,'control'),databasePath=join(root,'business.sqlite'),token=randomBytes(32).toString('hex');
  const env={...process.env,HOME:root,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:token,BATON_DESKTOP_CONTROL_ROOT:controlRoot,BATON_DB_PATH:databasePath,BATON_AUTH_DB_PATH:join(controlRoot,'auth.sqlite'),BATON_RUN_FILES_ROOT:join(root,'records'),BATON_RUNTIME_CONFIG_ROOT:join(controlRoot,'runtime'),BATON_WORKSPACE_ROOT:join(root,'work')};
  const child=fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','pipe','ipc'],env});let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
  t.after(async()=>{if(child.exitCode===null){const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}await rm(root,{recursive:true,force:true});});
  const ready=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('startup timeout '+stderr)),Number(process.env.BATON_TEST_STARTUP_TIMEOUT_MS||30000));child.once('message',value=>{clearTimeout(timer);resolve(value)});child.once('exit',code=>{clearTimeout(timer);reject(Error('exit '+code+' '+stderr))});});
  const origin='http://127.0.0.1:'+ready.port,path='/api/runtime/marketplace/updates';
  assert.equal((await fetch(origin+'/api/health')).status,200);assert.equal((await fetch(origin+path)).status,401);
  const setup=await fetch(origin+'/setup',{redirect:'manual',headers:{'X-Baton-Bootstrap':token}});
  const bootstrap=await fetch(origin+'/api/auth/bootstrap',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:setup.headers.get('set-cookie').split(';')[0]},body:JSON.stringify({username:'fixture-admin',password:'Disposable-plugin-test-519'})});assert.equal(bootstrap.status,201);
  const cookie=bootstrap.headers.get('set-cookie').split(';')[0];
  const request=(url,method='GET',body)=>fetch(origin+url,{method,headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
  assert.deepEqual(await (await request(path)).json(),{running:false,lastCheckedAt:null,lastResult:null});
  await assert.rejects(access(databasePath),{code:'ENOENT'});assert.equal((await (await request('/api/bootstrap?view=connection')).json()).businessReady,false,'status is connection metadata, not a business-database read');
  assert.equal((await request(path,'POST',{enabled:true})).status,400);
  const retired=await request(path+'/settings','PUT',{enabled:true,intervalMinutes:2});assert.equal(retired.status,410);assert.match((await retired.json()).error,/已移除/);
  assert.equal((await request(path,'POST',{})).status,202);
  let status;for(let i=0;i<50;i++){status=await (await request(path)).json();if(!status.running)break;await new Promise(resolve=>setTimeout(resolve,10));}
  assert.equal(status.running,false);assert.equal(status.lastResult.updatedPlugins,0);assert.ok(status.lastCheckedAt);assert.equal('enabled' in status,false);assert.equal('nextCheckAt' in status,false);
  const endpoint=join(root,'endpoint.json'),session=join(root,'cli-session.json');await writeFile(endpoint,JSON.stringify({origin,instanceId:ready.instanceId}),{mode:0o600});
  const cli=async(args,input)=>{const process=spawn(globalThis.process.execPath,[new URL('../cli/main.mjs',import.meta.url).pathname,...args,'--endpoint-file',endpoint,'--session-file',session,'--json'],{env,stdio:['pipe','pipe','pipe']});let stdout='',errors='';process.stdout.on('data',chunk=>stdout+=chunk);process.stderr.on('data',chunk=>errors+=chunk);process.stdin.end(input);const code=await new Promise(resolve=>process.once('exit',resolve));return {code,value:JSON.parse(stdout),errors};};
  assert.equal((await cli(['auth','login','--username','fixture-admin','--password-stdin'],'Disposable-plugin-test-519\n')).code,0);
  const trigger=await cli(['plugins','check-updates']);assert.equal(trigger.code,0,trigger.errors);assert.equal('enabled' in trigger.value.data,false);
  const receipt=await cli(['plugins','updates']);assert.equal(receipt.code,0,receipt.errors);assert.equal(receipt.value.data.running,false);assert.equal(receipt.value.data.lastResult.updatedPlugins,0);
  const obsolete=await cli(['plugins','auto-update','--file','-'],'{"enabled":true}');assert.equal(obsolete.code,2);assert.equal(obsolete.value.ok,false);
});
