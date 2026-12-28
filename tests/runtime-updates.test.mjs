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
