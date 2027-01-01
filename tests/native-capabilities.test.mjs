import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createNativeCapabilities} from '../server/runtime/native-capabilities.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'baton-caps-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const path = join(root,'codex'), file = join(root,'runtime-capabilities.json');
  const calls = join(root,'calls'), output = join(root,'output');
  await writeFile(path,`#!/bin/sh
test "$1 $2" = "features list" || exit 9
echo x >> "${calls}"
cat "${output}"
`,{mode:0o700});
  const config = {enabled:true,version:'1.0.0',reads:0};
  function start() {
    const service = createNativeCapabilities({
      resolve:provider=>{assert.equal(provider,'codex');return path;},
      readVersion:async()=>{config.reads++;return config.version;}
    });
    service.restore(root,()=>config.enabled);
    service.warm();
    return service;
  }
  return {start,path,file,config,output,
    count:async()=>(await readFile(calls,'utf8').catch(()=>'')).split('\n').length-1,
    record:async()=>JSON.parse(await readFile(file,'utf8')).codex};
}
const supported='apps stable false\n  skip_host_skill_discovery  under development   false\n';

test('enable, concurrent calls, re-enable and restart share one confirmed installation record',async t=>{
  const f=await fixture(t);
  f.config.enabled=false;
  const service=f.start();
  await service.refresh('codex','1.0.0');
  await service.refresh('pi','1.0.0');
  assert.equal(await f.count(),0);
  f.config.enabled=true;
  await writeFile(f.output,supported);
  const requests=[service.refresh('codex'),service.refresh('codex','1.0.0'),
    ...Array.from({length:10},()=>service.get('codex'))];
  for(const result of await Promise.all(requests)) assert.equal(result.skipHostSkillDiscovery,true);
  assert.equal((await stat(f.file)).mode & 0o777,0o600);
  assert.deepEqual((await f.record()).capabilities,{skipHostSkillDiscovery:true});
  await service.refresh('codex');
  await service.refresh('codex','1.0.0');
  assert.equal((await f.start().get('codex')).skipHostSkillDiscovery,true);
  assert.equal(f.config.reads,1);
  assert.equal(await f.count(),1);
});

test('negative results persist until the version, installation or required fields change',async t=>{
  const f=await fixture(t);
  await writeFile(f.output,'apps stable false');
  assert.equal((await f.start().get('codex')).skipHostSkillDiscovery,false);
  await writeFile(f.output,supported);
  const next=f.start();
  assert.equal((await next.get('codex')).skipHostSkillDiscovery,false);
  assert.equal(await f.count(),1);
  assert.equal((await next.refresh('codex','1.1.0')).skipHostSkillDiscovery,true);
  const record=await f.record();
  assert.equal(record.version,'1.1.0');
  await writeFile(f.file,JSON.stringify({codex:{...record,capabilities:{}}}));
  assert.equal((await f.start().get('codex')).skipHostSkillDiscovery,true);
  assert.equal(await f.count(),3);
  await writeFile(f.path,'\n# new install\n',{flag:'a'});
  await writeFile(f.output,'apps stable true');
  assert.equal((await f.start().get('codex')).skipHostSkillDiscovery,false);
  assert.equal(await f.count(),4);
});

test('failed, empty or malformed probes are unknown until version maintenance retries',async t=>{
  const f=await fixture(t);
  const service=f.start();
  assert.equal(await service.get('codex'),undefined);
  assert.equal(await service.get('codex'),undefined);
  assert.equal(await f.count(),1);
  for (const response of ['', 'not a feature list','apps stable false\ntruncated']) {
    await writeFile(f.output,response);
    assert.equal(await service.refresh('codex','1.0.0'),undefined);
    await assert.rejects(stat(f.file),{code:'ENOENT'});
  }
  await writeFile(f.output,supported);
  assert.equal((await service.refresh('codex','1.0.0')).skipHostSkillDiscovery,true);
  assert.equal(await f.count(),5);
  await writeFile(f.output,'');
  assert.equal(await service.refresh('codex','2.0.0'),undefined);
  assert.equal(await f.record(),undefined);
});

test('an explicit executable does not replace the enabled profile or its saved facts',async t=>{
  const f=await fixture(t);
  await writeFile(f.output,supported);
  const service=f.start();
  const original=await service.get('codex');
  await writeFile(f.output,'apps stable true');
  assert.equal((await service.get('codex',f.path)).skipHostSkillDiscovery,false);
  assert.equal(await service.get('codex'),original);
  assert.equal((await f.record()).capabilities.skipHostSkillDiscovery,true);
  assert.equal(await f.count(),2);
});
