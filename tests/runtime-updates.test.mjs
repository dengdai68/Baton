import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRuntimeUpdates} from '../server/runtime/updates.mjs';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const plan={path:'fixture',real:'fixture',source:'npm',current:'1.2.0'};
test('updates require a newer version, no overlapping invocation and verified readback',async()=>{
  let installs=0;
  const api=createRuntimeUpdates({discover:async()=>plan,read:async()=>plan.current,lookup:async()=>'1.10.0',apply:async()=>{installs++;}});
  assert.throws(()=>api.start('codex','upgrade'));
  api.start('codex','check-update');
  assert.throws(()=>api.start('codex','check-update'));
  await tick();
  await api.invoke('codex',async()=>assert.throws(()=>api.start('codex','upgrade')));
  api.start('codex','upgrade');
  assert.throws(()=>api.start('codex','upgrade'));
  await assert.rejects(api.invoke('codex',()=>assert.fail()),/正在更新/);
  await tick();
  assert.equal(installs,1);
  assert.equal(api.status('codex').phase,'update_failed');
});
test('unknown sources, preview channels and unavailable registries never expose diagnostics or install',async()=>{
  for(const [item,phase] of [[{source:'unknown'},'unsupported'],[{...plan,current:'1.0.0-beta'},'unsupported'],[plan,'check_failed']]){
    const api=createRuntimeUpdates({discover:async()=>item,read:async()=>item.current,lookup:async()=>{throw Error('secret');}});
    api.start('codex','check-update');await tick();
    assert.equal(api.status('codex').phase,phase);
    assert.doesNotMatch(JSON.stringify(api.status('codex')),/secret/);
    assert.throws(()=>api.start('codex','upgrade'));
  }
});
test('DSH RC numbers compare numerically without switching release channels',async()=>{
  for (const [target,phase] of [['0.2.2-rc.10','available'],['0.2.2-rc.1','current'],['0.3.0','unsupported']]) {
    const api=createRuntimeUpdates({discover:async()=>({...plan,current:'0.2.2-rc.2'}),read:async()=>'0.2.2-rc.2',lookup:async()=>target});
    api.start('dsh','check-update');
    await tick();
    assert.equal(api.status('dsh').phase,phase);
  }
});

test('only installed runtimes are checked after 30 seconds and every six hours, never upgraded',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const calls=[];
  const api=createRuntimeUpdates({discover:async id=>{calls.push(id);return plan;},read:async()=>plan.current,
    lookup:async()=>'1.3.0',apply:async()=>assert.fail('automatic upgrade')});
  const stop=api.schedule(id=>id==='codex');
  t.mock.timers.tick(29999);
  assert.deepEqual(calls,[]);
  t.mock.timers.tick(1);
  api.checkIfIdle('codex');
  await tick();
  assert.deepEqual(calls,['codex']);
  assert.equal(api.status('codex').phase,'available');
  t.mock.timers.tick(21600000);
  await tick();
  assert.deepEqual(calls,['codex','codex']);
  stop();
  t.mock.timers.tick(21600000);
  assert.equal(calls.length,2);
});

test('restart restores matching versions without network, executable paths or duplicate installs',async t=>{
  const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
  const root=await mkdtemp((await import('node:os')).tmpdir()+'/baton-version-');
  t.after(()=>rm(root,{recursive:true,force:true}));
  let queries=0,installs=0,current='1.2.0';
  const create=()=>createRuntimeUpdates({discover:async()=>({...plan,current}),read:async()=>current,
    lookup:async()=>{queries++;return '1.3.0';},apply:async()=>{installs++;current='1.3.0';}});
  const first=create();
  await first.restore(root);
  first.checkIfIdle('codex');await tick();
  const saved=await readFile(root+'/runtime-updates.json','utf8');
  assert.ok(JSON.parse(saved).codex.checkedAt>0);
  assert.doesNotMatch(saved,/fixture|path|args/);
  const second=create();await second.restore(root);
  assert.deepEqual(await second.snapshot('codex'),first.status('codex'));
  assert.equal(queries,1);assert.equal(installs,0);
  second.start('codex','upgrade');await tick();
  assert.equal(installs,1);
  const third=create();await third.restore(root);
  assert.equal(third.status('codex').phase,'current');
  current='1.4.0';
  const changed=create();await changed.restore(root);
  assert.equal((await changed.snapshot('codex')).phase,'idle');
  await writeFile(root+'/runtime-updates.json','broken');
  const broken=create();await broken.restore(root);
  assert.throws(()=>broken.start('codex','upgrade'));
});

test('runtime check queue runs two CLIs at most and releases the slot after failure',async()=>{
  const opened=[],pending=[];
  const api=createRuntimeUpdates({discover:async id=>{opened.push(id);return plan;},read:async()=>plan.current,
    lookup:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))});
  for (const id of ['codex','dsh','pi','pi']) api.checkIfIdle(id);
  await tick();
  assert.deepEqual(opened,['codex','dsh']);
  pending[0].reject(Error('offline'));
  await tick();
  assert.deepEqual(opened,['codex','dsh','pi']);
  assert.equal(api.status('codex').phase,'check_failed');
  for(const item of pending.slice(1)) item.resolve('1.2.0');
  await tick();
  assert.equal(api.status('pi').phase,'current');
});

test('upgrades run concurrently across providers and keep independent completion and failure states',async()=>{
  const releases=new Map(),versions=new Map();
  const api=createRuntimeUpdates({
    discover:async id=>({...plan,path:id,current:versions.get(id)||plan.current}),
    read:async item=>item.current,lookup:async()=>'1.3.0',
    apply:async(item,target)=>{
      await new Promise((resolve,reject)=>releases.set(item.path,{resolve,reject}));
      versions.set(item.path,target);
    }
  });
  for (const id of ['codex','pi']) api.start(id,'check-update');
  await tick();
  for (const id of ['codex','pi']) assert.equal(api.start(id,'upgrade').phase,'updating');
  await tick();
  assert.equal(releases.size,2);
  assert.throws(()=>api.start('codex','upgrade'),/正在检查或更新/);
  await assert.rejects(api.invoke('pi',async()=>{}),/正在更新/);
  releases.get('pi').reject(Error('offline'));
  await tick();
  assert.equal(api.status('pi').phase,'update_failed');
  assert.equal(api.status('codex').phase,'updating');
  assert.equal(api.busy(),true);
  releases.get('codex').resolve();
  await tick();
  assert.equal(api.status('codex').phase,'updated');
  assert.equal(api.busy(),false);
});

test('capability refresh observes local versions independently of registry and after upgrade',async()=>{
  const observed=[];
  let current='1.2.0',offline=true;
  const api=createRuntimeUpdates({
    discover:async()=>({...plan,current}),read:async()=>current,
    lookup:async()=>{if(offline)throw Error('offline');return '1.3.0';},
    apply:async()=>{current='1.3.0';},
    onVersion:(provider,version)=>observed.push([provider,version])
  });
  api.start('codex','check-update');
  await tick();
  assert.equal(api.status('codex').phase,'check_failed');
  offline=false;
  api.start('codex','check-update');
  await tick();
  api.start('codex','upgrade');
  await tick();
  assert.equal(api.status('codex').phase,'updated');
  assert.deepEqual(observed,[['codex','1.2.0'],['codex','1.2.0'],['codex','1.3.0']]);
});
