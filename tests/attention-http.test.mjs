// Exercise authenticated routes and the actual CLI against one isolated Mac service and a loopback relay.
import assert from 'node:assert/strict';
import test from 'node:test';
import {once} from 'node:events';
import {execFile,fork} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {DatabaseSync} from 'node:sqlite';
import {provisionWorkspace} from '../server/workspace-config.mjs';
import {createStore} from '../server/store.mjs';
import {storageDatabasePath} from '../server/storage-layout.mjs';
import {createAuth} from '../server/auth.mjs';
import {serviceIdentity} from '../server/relay-account.mjs';
import {createRelay} from '../relay/server.mjs';
import {call} from './relay-client.mjs';

const exec = promisify(execFile),base='/api/settings/notifications',push='/api/devices/current/push';
const tokenBody={platform:'ios',token:'ab'.repeat(32)};

/** Start a fixture HTTP listener and return its ephemeral origin. */
async function bind(server) {
  server.listen(0,'127.0.0.1');await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
test('Mac, direct and Relay delivery contracts, expiry, logout, revocation, reset and CLI share an isolated service', {timeout:60000}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-push-http-')),logs=join(root,'logs');
  const relay=createRelay({protocol:'http'}),relayUrl=await bind(relay);
  let child;
  t.after(async()=>{
    if (child?.exitCode === null && !child.signalCode) {const exited=once(child,'exit');child.kill();await exited;}
    await relay.shutdown();await rm(root,{recursive:true,force:true});
  });
  const placeholder=createServer(),direct=await bind(placeholder);
  await new Promise(resolve=>placeholder.close(resolve));
  provisionWorkspace(root,{mode:'local',origin:direct,port:Number(new URL(direct).port)});
  const admin={username:'operator',password:'Disposable-only-Password'};
  const authPath=join(root,'auth.sqlite'),auth=createAuth({databasePath:authPath});
  await auth.setAdministrator(admin.username,admin.password);auth.close();
  const env={...process.env,HOME:root,BATON_RELAY_URL:relayUrl,BATON_DESKTOP_PORT:'0',BATON_BOOTSTRAP_TOKEN:randomBytes(32).toString('hex'),
    BATON_AUTH_DB_PATH:authPath,BATON_WORKSPACE_ROOT:join(root,'work'),BATON_DESKTOP_CONTROL_ROOT:root,BATON_LOG_DIR:logs};
  const seed=createStore({databasePath:storageDatabasePath(root),configurationDirectory:root,workspaceRoot:env.BATON_WORKSPACE_ROOT});
  const agent=seed.createAgent({name:'Employee'}), task=seed.createTask({title:'Attention',objective:'Fixture',memberAgentIds:[agent.id],managerAgentId:agent.id});
  const run=seed.createRun(task.id);seed.requestHumanAcceptance(run.id);
  const sweepRuns = Array.from({length:2},()=>{
    const task = seed.createTask({title:'Expiry',objective:'Fixture',memberAgentIds:[agent.id],managerAgentId:agent.id});
    const run = seed.createRun(task.id);seed.requestHumanAcceptance(run.id);return run.id;
  });
  seed.close();
  child=fork(new URL('../server/index.mjs',import.meta.url),[],{stdio:['ignore','ignore','ignore','ipc'],env});
  const [ready]=await once(child,'message'),origin='http://127.0.0.1:'+ready.port;
  const endpointFile=join(root,'endpoint.json'),sessionFile=join(root,'cli-session.json');
  await writeFile(endpointFile,JSON.stringify({origin,instanceId:ready.instanceId}),{mode:0o600});
  assert.equal((await fetch(origin+base)).status,401);assert.equal((await fetch(origin+base+'/credentials/apns')).status,401);
  const headers={Origin:origin,'Content-Type':'application/json'};
  const login=await fetch(origin+'/api/auth/login',{method:'POST',headers,body:JSON.stringify(admin)});
  headers.Cookie=login.headers.get('set-cookie').split(';')[0];
  const mac=(path,method='GET',input)=>fetch(origin+path,{method,headers,body:JSON.stringify(input)});
  assert.equal((await mac(push,'PUT',tokenBody)).status,403);
  const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).privateKey.export({type:'pkcs8',format:'pem'});
  for (const method of ['PUT','GET','DELETE']) assert.equal((await mac(base+'/credentials/apns',method,method==='PUT'?{private_key:key}:undefined)).status,404);
  assert.equal((await mac(base+'/test','POST',{})).status,404);
  const info=async()=>(await (await mac('/api/settings/current-workspace')).json()).devices;
  const count=()=>{const db=new DatabaseSync(join(root,'notifications.sqlite'));try{return db.prepare('SELECT count(*) AS n FROM devices WHERE token IS NOT NULL').get().n;}finally{db.close();}};
  async function directPhone() {
    const response=await fetch(direct+'/login',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({name:admin.username,password:admin.password,bearer:true})});
    const {token}=await response.json();
    return (path,method='GET',data)=>fetch(direct+path,{method,headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(data)});
  }
  const phone=await directPhone();
  const stream=await phone('/api/workspace/events');
  assert.equal(stream.status,200);
  const reader=stream.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    assert.match((await reader.read()).value,/event: ready/);
    assert.equal((await mac('/api/runs/'+run.id+'/confirm-completion','POST',{})).status,200);
    let frames='';
    while (!frames.includes('event: attention')) frames+=(await reader.read()).value;
    const notice=JSON.parse(frames.match(/event: attention\ndata: ([^\n]+)/)[1]);
    assert.equal(notice.type,'run.completed');assert.equal(notice.taskId,task.id);
    assert.equal(count(),0,'foreground delivery requires no registered push device');
  } finally { await reader.cancel(); }
  assert.equal((await phone(base)).status,200);assert.equal((await phone(base,'PUT',{showNames:false})).status,403);
  assert.equal((await phone(base+'/credentials/apns')).status,403);
  assert.equal((await phone(push,'PUT',{...tokenBody,id:'another'})).status,400);
  assert.equal((await phone(push,'PUT',tokenBody)).status,200);
  assert.equal((await phone(push,'DELETE',{deviceId:'another'})).status,400);
  assert.equal((await phone(push,'DELETE',{})).status,200);
  await phone(push,'PUT',tokenBody);assert.equal(count(),1);
  await phone('/logout','POST',{});assert.equal(count(),0);
  const next=await directPhone();await next(push,'PUT',tokenBody);
  const directId=(await (await next('/api/settings/current-workspace')).json()).deviceId;
  await mac('/api/account/devices/'+directId,'DELETE');assert.equal(count(),0);
  const relayPhone=serviceIdentity(join(root,'phone'));
  async function paired() {
    for (let i=0;i<100 && !(await (await mac('/api/account/relay')).json()).registered;i++) await sleep(25);
    const invite=await (await mac('/api/account/relay/invites','POST',{})).json();
    const link=Object.fromEntries(new URL(invite.link).searchParams);
    const result=await call(relayUrl,undefined,relayPhone,link,'/relay/redeem',{t:link.t});
    assert.equal(result.status,200);
    const send=(path,method,input)=>call(relayUrl,undefined,relayPhone,{r:result.channel,fp:link.fp},path,input,result.token,method);
    assert.equal((await send(push,'PUT',tokenBody)).status,200);
    assert.equal((await send(base+'/credentials/fcm','GET')).status,403);
    return {send,id:result.channel};
  }
  const first=await paired();
  assert.ok((await info()).every(d=>!Object.hasOwn(d,'push')));
  assert.deepEqual(await first.send('/logout', 'POST', {unknown: 1}), {status: 400, error: 'input 包含未知字段', field: 'input'});
  assert.deepEqual(await first.send('/api/tasks', 'POST', {title: 'fixture'}), {status: 400, error: 'input.objective 必填', field: 'input.objective'});
  await first.send('/logout','POST',{});assert.equal(count(),0);
  const second=await paired();await mac('/api/account/devices/'+second.id,'DELETE');assert.equal(count(),0);
  await paired();const third=await directPhone();await third(push,'PUT',tokenBody);
  // Simulate the existing gateway session deadlines, then make a test send sweep both registrations.
  for (const name of ['workspace-access.sqlite','relay-access.sqlite']) {
    const db=new DatabaseSync(join(root,name));db.exec('UPDATE token_sessions SET expires=0');db.close();
  }
  assert.equal((await mac('/api/runs/'+sweepRuns[0]+'/confirm-completion','POST',{})).status,200);assert.equal(count(),0);
  t.diagnostic('current identity enforced on both gateways; logout, operator revoke and expiry removed registrations');
  await writeFile(sessionFile,JSON.stringify({origin,cookie:headers.Cookie,expiresAt:null}),{mode:0o600});
  const cli=async(...args)=>(await exec(process.execPath,['cli/main.mjs','notifications',...args,'--endpoint-file',endpointFile,'--session-file',sessionFile],{env})).stdout;
  const patch=join(root,'preferences.json');
  await writeFile(patch,JSON.stringify({showNames:false,events:{'run.failed':{push:false}},reminderHours:4}));
  assert.match(await cli('get'),/run.failed/);assert.equal(JSON.parse(await cli('get','--json')).data.reminderHours,24);
  assert.match(await cli('update','--file',patch),/4 小时/);
  assert.equal(JSON.parse(await cli('update','--file',patch,'--json')).data.events['run.failed'].push,false);
  await assert.rejects(cli('test'));
  assert.match(await cli('update','--help'),/--file/);
  const fourth=await directPhone();await fourth(push,'PUT',tokenBody);await paired();
  const reset=createAuth({databasePath:authPath});await reset.setAdministrator(admin.username,admin.password);reset.close();
  const renewed=await fetch(origin+'/api/auth/login',{method:'POST',headers,body:JSON.stringify(admin)});
  headers.Cookie=renewed.headers.get('set-cookie').split(';')[0];
  assert.equal((await mac('/api/runs/'+sweepRuns[1]+'/confirm-completion','POST',{})).status,200);assert.equal(count(),0);
  const files=await readdir(logs,{recursive:true,withFileTypes:true});
  for (const entry of files.filter(e=>e.isFile())) {
    const data=await readFile(join(entry.parentPath,entry.name),'utf8');
    assert.ok(!data.includes(key.split('\n')[1]));assert.ok(!data.includes(tokenBody.token));
  }
  t.diagnostic('CLI get/update in text and JSON exercised real HTTP; private key and token absent from diagnostics');
});
