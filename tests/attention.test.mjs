import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdirSync,mkdtempSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {createServer as http2} from 'node:http2';
import {generateKeyPairSync,verify} from 'node:crypto';
import {setImmediate as tick,setTimeout as sleep} from 'node:timers/promises';
import {createAttention} from '../server/attention.mjs';
import {DatabaseSync} from 'node:sqlite';
import {createPushTransport,pushCredentials} from '../server/push.mjs';
import {createStore} from '../server/store.mjs';
import {desktopNotice} from '../apps/electron/notifications.mjs';
import {deviceApiAllowed} from '../server/workspace-http.mjs';

const hour = 3600000;
const item = {id:'evt_one',type:'run.failed',runId:'run_one',taskId:'task_one',title:'Task'};
const token = 'ab'.repeat(32);
const native = {keyId:'APPLE12345',teamId:'TEAMA12345'};
const google = {project_id:'fixture-project',client_email:'fixture@fixture-project.iam.gserviceaccount.com'};

/** Create private fixture roots and close each service before removing its data. */
function fixture(t,options={}) {
  const root = mkdtempSync(join(tmpdir(),'attention-')),notices = [],logs = [];
  let service;
  function open() {
    return service = createAttention({root,credentialsRoot:join(root,'keys'),desktop:n=>notices.push(n),deviceValid:()=>true,
      installationId:()=> 'workspace',diagnostic:(...args)=>logs.push(args),...options});
  }
  open();
  t.after(()=>{service.close();rmSync(root,{recursive:true,force:true});});
  const keyDir = join(root,'keys','push');
  mkdirSync(keyDir,{recursive:true,mode:0o700});
  function saveKey(kind,input) { writeFileSync(join(keyDir,kind+'.json'),JSON.stringify(input),{mode:0o600}); }
  function device(source,id) {
    const db = new DatabaseSync(join(root,'notifications.sqlite'),{readOnly:true});
    try {
      const row = db.prepare('SELECT token IS NOT NULL AS registered,result AS lastResult FROM devices WHERE source=? AND id=?').get(source,id);
      return {...row,registered:Boolean(row?.registered)};
    } finally { db.close(); }
  }
  return {root,notices,logs,device,saveKey,get service(){return service;},restart(){service.close();open();}};
}

/** Bind push endpoints only on ephemeral loopback ports. */
async function listen(t,server) {
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  return 'http://127.0.0.1:'+server.address().port;
}
/** Wait for asynchronous delivery completion without depending on network speed. */
async function until(predicate) {
  for (let i=0;i<500;i++) { if (predicate()) return; await sleep(10); }
  assert.fail('fixture delivery did not finish');
}
// Generate disposable signing keys for this test process.
function keyPair(kind) {
  const {privateKey,publicKey} = kind === 'ios' ? generateKeyPairSync('ec',{namedCurve:'prime256v1'}) : generateKeyPairSync('rsa',{modulusLength:2048});
  return {private_key:privateKey.export({type:'pkcs8',format:'pem'}),publicKey};
}
/** Verify the signature with the generated public key, then inspect both JOSE sections. */
function decode(jwt,key) {
  const [a,b,s] = jwt.split('.');
  assert.ok(verify('sha256',Buffer.from(a+'.'+b),{key,dsaEncoding:'ieee-p1363'},Buffer.from(s,'base64url')));
  return [a,b].map(part=>JSON.parse(Buffer.from(part,'base64url')));
}

test('committed human questions and first failure notify once; rollback, recovery and paused work remain quiet',async t=>{
  const root=mkdtempSync(join(tmpdir(),'attention-store-')),store=createStore({workspaceRoot:root});
  t.after(()=>{store.close();rmSync(root,{recursive:true,force:true});});
  const agent=store.createAgent({name:'Fixture'}),input={title:'Private task',objective:'fixture',managerAgentId:agent.id,memberAgentIds:[agent.id]};
  const task=store.createTask(input),run=store.createRun(task.id),notices=[];
  store.subscribeNotifications(n=>notices.push(n)); store.initializeDispatches(run.id);
  const delivery=store.claimDispatch(run.id);
  const ask=()=>store.askQuestion(delivery.id,{audience:'human',question:'PRIVATE BODY'});
  assert.throws(()=>store.transaction(()=>{ask();throw Error('rollback');}),/rollback/);
  assert.equal(notices.length,0);
  const question=ask();
  store.syncWaiting(run.id);store.recoverInterruptedRun(run.id);
  assert.deepEqual(notices.map(n=>n.id),[question.id]);assert.ok(!JSON.stringify(notices).includes('PRIVATE BODY'));
  assert.equal((await Array.fromAsync(store.attentionWaits()))[0].status,'awaiting_human');
  store.pauseRun(run.id);assert.deepEqual((await Array.fromAsync(store.attentionWaits())),[]);
  store.resumeRun(run.id);
  store.failRun(run.id,'PRIVATE FAILURE','runtime');store.failRun(run.id,'second failure','runtime');
  assert.deepEqual(notices.map(n=>n.type),['run.awaiting_human','run.failed']);
  assert.ok(notices.every(n=>desktopNotice(n)?.route === '/runs/'+run.id));
  assert.equal((await Array.fromAsync(store.attentionWaits()))[0].status,'failed');
  const automation=store.saveAutomation({...input,cron:'0 9 * * *'}), record=store.triggerAutomation(automation.id);
  store.requestHumanAcceptance(record.runId);
  assert.ok(!(await Array.fromAsync(store.attentionWaits())).some(row=>row.runId === record.runId));
  store.saveAutomation({enabled:false},automation.id);
  assert.ok((await Array.fromAsync(store.attentionWaits())).some(row=>row.runId === record.runId));
  store.confirmRunCompletion(record.runId);
  const replacement=store.createTask(input), finished=store.createRun(replacement.id);
  store.requestHumanAcceptance(finished.id);store.confirmRunCompletion(finished.id);store.archiveTask(replacement.id);
  assert.ok(!(await Array.fromAsync(store.attentionWaits())).some(row=>row.runId===finished.id));
  t.diagnostic('verified transactional notices, recovery, pause, archive and automation confirmation eligibility');
});

test('persistent reminder watermarks coalesce downtime, cap three and restart the clock on a new wait',async t=>{
  let now=5*hour;
  const f=fixture(t,{now:()=>now});
  let wait={...item,since:now,status:'failed'};
  const check=()=>f.service.check([wait]);
  assert.equal(f.service.preferences().reminderHours,24);
  f.service.update({reminderHours:4});
  await check();now+=4*hour;await check();assert.equal(f.notices.length,1);
  f.restart();await check();assert.equal(f.notices.length,1);
  now+=30*hour;await check();await check();assert.equal(f.notices.length,2);
  now+=4*hour;await check();now+=4*hour;await check();assert.equal(f.notices.length,3);
  assert.equal(new Set(f.notices.map(n=>n.id)).size,3);
  assert.ok(desktopNotice(f.notices[1]).options.title.includes('34'));
  await f.service.check([]); wait={...wait,since:now,status:'awaiting_acceptance'};await check();assert.equal(f.notices.length,3);
  now+=4*hour;await check();assert.equal(f.notices.length,4);
  f.service.update({reminderHours:0});now+=50*hour;await check();assert.equal(f.notices.length,4);
  t.diagnostic('3 deliveries in the first wait, 1 after re-entry, none while disabled');
});

test('delivery filters preferences and metadata before either channel and binds registration to the authenticated device',async t=>{
  const sent=[],active=new Set(['ios1','second']);
  const f=fixture(t,{deviceValid:(src,id)=>src==='direct' && active.has(id),transport:async (key,row,message)=>{sent.push(message);return {result:'sent'};}});
  const put=(body,id='ios1')=>f.service.register('direct',id,body);
  assert.throws(()=>put({platform:'ios',token,deviceId:'second'}));
  assert.throws(()=>put({platform:'ios',token:'bad'}));
  assert.throws(()=>put({platform:'ios',token},'revoked'));
  put({platform:'ios',token});assert.equal(statSync(join(f.root,'notifications.sqlite')).mode & 0o777,0o600);
  for (const scope of ['mobile','desktop']) for (const method of ['GET','PUT','DELETE']) {
    assert.equal(deviceApiAllowed(method,'/api/settings/notifications/credentials/apns',scope),false);
  }
  assert.ok(deviceApiAllowed('GET','/api/settings/notifications'));assert.ok(!deviceApiAllowed('PUT','/api/settings/notifications'));
  assert.throws(()=>f.service.update({events:{unknown:{push:false}}}));
  assert.throws(()=>f.service.update({reminderHours:1}));
  f.service.update({events:{'run.failed':{desktop:false,push:false}}});
  f.service.publish(item);await tick();assert.equal(f.notices.length+sent.length,0);
  f.service.update({showNames:false,events:{'run.failed':{push:true,desktop:true}}});
  const live={...item,id:'evt_two',title:'api_key: PRIVATE_SENTINEL',body:'PRIVATE BODY',trace:'/PRIVATE/PATH'};
  writeFileSync(join(f.root,'desktop-preferences.json'),JSON.stringify({language:'en'}));
  f.service.publish(live);f.service.publish(live);await until(()=>sent.length===1);
  assert.equal(sent[0].alert.title,'Task failed and needs attention');
  assert.equal(f.notices.length,1);assert.equal(sent.length,1);
  assert.equal(sent[0].alert.body,'Open the task to see what stopped it and how to retry.');
  assert.deepEqual(sent[0].data,{installationId:'workspace',type:item.type,noticeId:live.id,runId:item.runId,taskId:item.taskId});
  assert.ok(!JSON.stringify([f.notices,sent,f.logs]).includes('PRIVATE'));assert.ok(!JSON.stringify(f.logs).includes(token));
  active.clear();f.service.publish({...item,id:'delivery_0'});assert.ok(!f.device('direct','ios1').registered);
  t.diagnostic('both disabled → 0 deliveries; both enabled → 1 per channel; expired registration pruned');
});

test('push credentials are validated on each file read, including after key rotation',t=>{
  const f=fixture(t),keys=pushCredentials(join(f.root,'keys'));
  for(const [kind,fields,algorithm] of [['apns',native,'ios'],['fcm',google,'android']]) {
    assert.equal(keys.read(kind),null);
    f.saveKey(kind,{...fields,private_key:keyPair(algorithm).private_key});
    const first=keys.read(kind).fingerprint;
    f.saveKey(kind,{...fields,private_key:keyPair(algorithm).private_key});
    assert.notEqual(keys.read(kind).fingerprint,first);
    f.saveKey(kind,{...fields,private_key:'sentinel'});
    assert.throws(()=>keys.read(kind));
  }
});

test('HTTP/2 Apple delivery verifies ES256, caches authorization and environment, invalidates and bounds retries',async t=>{
  const pair=keyPair('ios'),records=[],delays=[];
  let status=200,reason='';
  async function apple(environment) {
    const server=http2();
    server.on('stream',(stream,headers)=>{
      let text='';
      stream.on('data',chunk=>{text+=chunk;});
      stream.on('end',()=>{
        records.push({environment,headers,body:JSON.parse(text)});
        const rejected=environment==='production';
        stream.respond({':status':rejected ? 400 : status});stream.end(JSON.stringify({reason:rejected ? 'BadDeviceToken' : reason}));
      });
    });
    return listen(t,server);
  }
  const productionUrl=await apple('production'),sandboxUrl=await apple('sandbox');
  const now=Date.now(),transport=createPushTransport({productionUrl,sandboxUrl,now:()=>now});
  const f=fixture(t,{transport,delay:async ms=>{delays.push(ms);}});
  f.saveKey('apns',{...native,private_key:pair.private_key});
  const register=()=>f.service.register('direct','ios1',{platform:'ios',token});
  register();f.service.publish(item);await until(()=>f.device('direct','ios1').lastResult==='sent');
  const {headers,body}=records[1],jwt=headers.authorization.split(' ')[1];
  const [header,claims]=decode(jwt,pair.publicKey);
  assert.deepEqual(header,{alg:'ES256',kid:native.keyId});assert.deepEqual(claims,{iss:native.teamId,iat:Math.floor(now/1000)});
  assert.equal(headers[':path'],'/3/device/'+token);assert.equal(headers['apns-topic'],'com.dengdai68.baton.mobile');
  assert.equal(headers['apns-push-type'],'alert');assert.equal(headers['apns-priority'],'10');
  assert.equal(Number(headers['apns-expiration']),Math.floor(now/1000)+86400);assert.equal(headers['apns-collapse-id'].length,64);
  assert.equal(body.aps['thread-id'],item.taskId);assert.equal(body.aps.sound,'default');
  assert.ok(body.aps.alert.body.endsWith(' · '+item.title));
  assert.deepEqual(Object.keys(body).sort(),['aps','body']);
  assert.deepEqual(body.body,{installationId:'workspace',type:item.type,noticeId:item.id,runId:item.runId,taskId:item.taskId});
  status=503;f.service.publish({...item,id:'retry'});await until(()=>f.device('direct','ios1').lastResult==='failed');
  assert.deepEqual(delays,[30000,120000]);assert.deepEqual(records.map(r=>r.environment),['production',...Array(4).fill('sandbox')]);
  assert.ok(records.every(r=>r.headers.authorization === 'bearer '+jwt));assert.ok(records.every(r=>r.headers['apns-collapse-id'] === headers['apns-collapse-id']));
  status=410;reason='Unregistered';f.service.publish({...item,id:'delivery_1'});await until(()=>!f.device('direct','ios1').registered);
  register();status=400;reason='BadDeviceToken';f.service.publish({...item,id:'delivery_2'});await until(()=>!f.device('direct','ios1').registered);
  assert.ok(!JSON.stringify(f.logs).includes(token));assert.ok(!JSON.stringify(f.logs).includes(jwt));
  t.diagnostic('production → sandbox verified; three attempts on 503, 410 and dual BadDeviceToken removed registrations');
});

test('FCM v1 exchanges and caches signed OAuth grants and distinguishes invalid messages from invalid tokens',async t=>{
  const pair=keyPair('android'),calls=[],grants=[];
  let code='',message='';
  const server=createServer(async(req,res)=>{
    let raw='';for await (const chunk of req) raw+=chunk;
    if (req.url==='/oauth') {
      grants.push(new URLSearchParams(raw).get('assertion'));
      res.end(JSON.stringify({access_token:'fixture-grant',expires_in:3600}));return;
    }
    calls.push({path:req.url,auth:req.headers.authorization,body:JSON.parse(raw)});
    res.statusCode=code ? 400 : 200;
    res.end(JSON.stringify({error:{status:code,message,details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:code}]}}));
  });
  const fcmUrl=await listen(t,server),oauthUrl=fcmUrl+'/oauth',now=Date.now();
  const f=fixture(t,{transport:createPushTransport({fcmUrl,oauthUrl,now:()=>now})});
  f.saveKey('fcm',{...google,private_key:pair.private_key});
  const register=()=>f.service.register('relay','android1',{platform:'android',token:'token-fixture-android'});
  register();f.service.publish(item);await until(()=>f.device('relay','android1').lastResult==='sent');
  const [header,claims]=decode(grants[0],pair.publicKey);
  assert.equal(header.alg,'RS256');assert.equal(claims.aud,oauthUrl);assert.equal(claims.iss,google.client_email);
  assert.equal(claims.scope,'https://www.googleapis.com/auth/firebase.messaging');assert.equal(claims.exp-claims.iat,3600);
  assert.equal(calls[0].path,'/v1/projects/fixture-project/messages:send');assert.equal(calls[0].auth,'Bearer fixture-grant');
  const sent=calls[0].body.message;
  assert.equal(sent.android.priority,'HIGH');assert.equal(sent.android.notification.channel_id,'attention');assert.equal(sent.data.installationId,'workspace');
  assert.ok(sent.notification.body.endsWith(' · '+item.title));
  assert.equal(sent.data.body,undefined);
  code='INVALID_ARGUMENT';message='Bad priority';f.service.publish({...item,id:'delivery_3'});await until(()=>f.device('relay','android1').lastResult==='rejected');
  assert.ok(f.device('relay','android1').registered);
  message='The registration token is not a valid FCM registration token';f.service.publish({...item,id:'delivery_4'});await until(()=>!f.device('relay','android1').registered);
  register();code='UNREGISTERED';f.service.publish({...item,id:'delivery_5'});await until(()=>!f.device('relay','android1').registered);
  assert.equal(grants.length,1);
  t.diagnostic('one OAuth exchange for four sends; invalid message retained the token, invalid registration removed it');
});

test('editing or answering one of several questions preserves the current wait; a committed re-entry resets it',async t=>{
  let now=hour;
  const f=fixture(t,{now:()=>now});
  const wait={...item,status:'awaiting_human',since:now};
  f.service.update({reminderHours:4});
  f.service.beginWait(wait);now+=4*hour;
  await f.service.check([{...wait,since:now-hour}]);
  assert.equal(f.notices.length,1);
  now+=hour;f.service.beginWait({...wait,since:now});await f.service.check([wait]);
  now+=3*hour;await f.service.check([wait]);assert.equal(f.notices.length,1);
  now+=hour;await f.service.check([wait]);assert.equal(f.notices.length,2);
  assert.equal(f.notices[1].hours,4);
  t.diagnostic('a changed candidate timestamp kept the watermarked wait; a new entry restarted its four-hour clock');
});


test('foreground phone subscribers receive committed metadata without push registration or credentials',t=>{
  const f=fixture(t), events=[];
  const unsubscribe=f.service.subscribeMobile(notice=>events.push(notice));
  f.service.update({showNames:false,events:{'run.failed':{push:false}}});
  f.service.publish(item);
  const chat={id:'m_1',type:'communication.failed',conversationId:'chat',title:'PRIVATE',senderName:'PRIVATE'};
  f.service.publish(chat); f.service.publish(chat);
  assert.deepEqual(events,[{id:'m_1',type:chat.type,conversationId:'chat',installationId:'workspace'}]);
  assert.equal(desktopNotice(chat).route,'/communication/chat');
  unsubscribe();f.service.publish({...chat,id:'m_2'});assert.equal(events.length,1);
});
