import test from 'node:test';
import assert from 'node:assert/strict';
import {actionLine,crashPage,logTime,validAction,jsCategory,reportReason,jsReason,matchingOwner,sessions,slots,chunks,lines} from '../src/workspace/crash.ts';

test('action log discards parameters and JS errors discard messages and paths',()=>{
  assert.equal(crashPage(['task','members','secret']),'task.members');
  assert.equal(crashPage(['task','secret']),'task');
  assert.equal(crashPage(['secret','members']),'other');
  assert.equal(actionLine('open',['task','secret'],1760000000000),'1760000000000 open task');
  assert.equal(actionLine('touch',['secret'],1760000000000),'1760000000000 touch other');
  const error=new TypeError('secret');
  error.stack='TypeError secret\n at fn (file:///private/secret.js:12:34)';
  assert.equal(jsReason(error),'js:TypeError 12:34');
});
test('log files fit in decimal 10 MB even with all markers present',()=>{
  const bytes=Buffer.byteLength(actionLine('touch',['settings'])+'\n');
  assert.ok(bytes<=32);
  assert.ok(slots*(chunks*lines*32+1024+1500)<=10000000);
  assert.ok((slots+1)*(chunks*lines*32+1024+1500)<=10000000);
});
test('session grouping ignores unrelated files and orders oldest first',()=>{
  assert.deepEqual(sessions(['baton-fatal-1760000000001-b','baton-log-1760000000000-a.4',
    'baton-log-1760000000001-b','unrelated']),['1760000000000-a','1760000000001-b']);
});
test('pending reports cannot move across installations or paired sessions',()=>{
  const owner=JSON.stringify(['A',123]);
  assert.ok(matchingOwner(owner,'A',123));
  assert.ok(!matchingOwner(owner,'B',123));
  assert.ok(!matchingOwner(owner,'A',456));
});

import {registerHooks} from 'node:module';
import {setImmediate as tick} from 'node:timers/promises';

test('startup delivery stays asynchronous, retries offline, checks ACK and preserves foreign reports',async t=>{
  const adapter='data:text/javascript,'+encodeURIComponent(`
    export const files=new Map(), documentDirectory='file:///',Platform={OS:'ios'};
    let fail=false;
    export function failOnce(){fail=true;}
    export const readDirectoryAsync=async()=>{
      if(fail){fail=false;throw Error('temporary');}
      return [...files.keys()].map(path=>path.slice(documentDirectory.length));
    };
    export const unreadable=new Set();
    export const readAsStringAsync=async path=>{
      if(unreadable.has(path))throw Error('read');
      return files.get(path);
    };
    let failOwner=false;
    export function failNextWrite(){failOwner=true;}
    export const writeAsStringAsync=async(path,value)=>{
      if(failOwner){failOwner=false;throw Error('owner');}
      files.set(path,value);
    };
    export const deleteAsync=async path=>files.delete(path);
    export let wake,active,marked;
    export const AppState={addEventListener(_,callback){wake=callback;return {remove(){}}}};
    export default {expoConfig:{version:'2'},armCrash(id){active=id},markFatal(value){marked=value}};
  `);
  const hooks=registerHooks({resolve(name,ctx,next){
    if(name==='./crash')return next('./crash.ts',ctx);
    if(['expo-file-system/legacy','expo-constants','react-native','baton-transport'].includes(name))
      return {url:adapter,shortCircuit:true};
    return next(name,ctx);
  }});
  t.after(()=>hooks.deregister());
  let fatal;
  const previous=globalThis.ErrorUtils;
  globalThis.ErrorUtils={getGlobalHandler:()=>()=>{},setGlobalHandler:fn=>{fatal=fn}};
  t.after(()=>{globalThis.ErrorUtils=previous;});
  const {startLog,note}=await import('../src/workspace/crash-log.ts');
  const native=await import(adapter);
  const {files}=native;
  const cached=new TypeError('private\n    at fake (index.bundle:731942:564321)');
  void cached.stack;
  for(const message of ['redacted','private','']){
    cached.message=message;
    fatal(cached,true);
    assert.equal(native.marked,'js:TypeError');
  }
  const id='1760000000000-abc', foreign='1760000000001-abc';
  for(const key of [id,foreign]){
    files.set('file:///baton-log-'+key,JSON.stringify([key===id?'A':'B',1])+'\n1');
    files.set('file:///baton-fatal-'+key,'js:Error 731942:564321');
  }
  files.set('file:///baton-log-'+id+'.0','1760000000000 open task\n1760000000000 tou');
  files.set('file:///baton-log-'+id+'.1','');
  const broken='file:///baton-log-'+id+'.2';
  files.set(broken,'1760000000001 touch chat');
  native.unreadable.add(broken);
  const sent:any[]=[];
  const stop=startLog('A',1,{async post(path:string,data:any){
    sent.push({path,data});
    if(sent.length===1)throw Error('offline');
    return {id:sent.length===2?'wrong':id};
  }} as any);
  t.after(()=>stop?.());
  note('open',['tasks','private']);
  assert.equal(sent.length,0);
  await tick();
  assert.equal(sent.length,1);
  assert.deepEqual(sent[0].data.actions,['1760000000000 open task']);
  assert.equal(sent[0].data.version,'1');
  assert.equal(sent[0].data.reason,'js:Error');
  assert.equal(files.get('file:///baton-log-'+native.active+'.0').endsWith(' open task'),true);
  native.wake('active');await tick();
  assert.ok(files.has('file:///baton-fatal-'+id));
  native.wake('active');await tick();
  assert.equal(files.has('file:///baton-fatal-'+id),false);
  assert.ok(files.has('file:///baton-fatal-'+foreign));
  assert.ok(!files.has(broken));
  assert.ok(sent.every(({data})=>data.actions.length===1 && data.actions[0]==='1760000000000 open task'));
  assert.equal(sent.length,3);
  assert.ok(sent.every(({path,data})=>path==='/api/devices/current/crashes' && data.id===id));
  stop?.();
  files.clear();

  await t.test('cancelled startup does not reserve a slot by evicting pending reports',async()=>{
    for(let i=0;i<slots;i++){
      const key=String(1760000000000+i)+'-qa';
      files.set('file:///baton-log-'+key,'["B",1]\n1');
      files.set('file:///baton-fatal-'+key,'js:Error');
    }
    const before=new Map(files);
    const cancel=startLog('A',1,{} as any);
    await Promise.resolve();
    cancel?.();
    await tick();
    assert.deepEqual(files,before);
    native.failNextWrite();
    const failed=startLog('A',1,{} as any);
    await tick();
    failed?.();
    assert.deepEqual(files,before);
    const active=startLog('A',1,{} as any);
    await tick();
    assert.ok(native.active);
    assert.equal(files.size,before.size+1);
    active?.();
    await tick();
    for(const [key,value] of before)assert.equal(files.get(key),value);
    files.clear();
  });

  await t.test('foreground retries failed initialization and rotates a full startup buffer',async()=>{
    native.failOnce();
    const finish=startLog('A',1,{} as any);
    try {
      for(let i=0;i<lines;i++)note('touch',['task']);
      await tick();
      assert.equal(files.size,0);
      native.wake('active');
      native.wake('active');
      await tick();
      assert.ok(native.active);
      for(let i=0;i<300;i++)note('touch',['task']);
      native.wake('background');
      await tick();
      const parts=[...files].filter(([key])=>key.includes('.'));
      assert.equal(parts.length,5);
      assert.equal(parts.flatMap(([,text])=>text.split('\n')).length,396);
    } finally { finish?.(); }
  });
});

test('multiline error messages cannot contribute numeric pairs or fake frames',()=>{
  const error=new TypeError('PRIVATE\naccount:731942:564321\n    at fake (index.bundle:123:456)');
  error.stack='TypeError: '+error.message+'\n    at real (address at index.android.bundle:1:789)\n    at main.jsbundle:23:45';
  assert.equal(jsReason(error),'js:TypeError 1:789 23:45');
  error.stack='TypeError\naccount:731942:564321\n    at real (index.js:12:34)';
  assert.equal(jsReason(error),'js:TypeError 12:34');
});

import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('iOS marker maps unknown names to a fixed category and caps encoded bytes',
  {skip:process.platform!=='darwin'},t=>{
    const directory=mkdtempSync(join(tmpdir(),'baton-marker-'));
    t.after(()=>rmSync(directory,{recursive:true,force:true}));
    const source=readFileSync(new URL('../modules/baton-transport/ios/BatonTransportModule.swift',import.meta.url),'utf8');
    const start=source.indexOf('private enum FatalMarker');
    assert.ok(start>=0);
    const script=join(directory,'marker.swift');
    // Exercise the production Foundation handler in a disposable process without Expo or an app.
    writeFileSync(script,'import Foundation\n'+source.slice(start)+String.raw`
extension FatalMarker {
  static func destination(_ name: String) {
    file = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent(name)
  }
}
FatalMarker.arm("")
let combined = "A" + String(repeating: "\u{301}", count: 24000)
for (index, name) in ["Example_PRIVATE_564321", "Custom:Error", combined, "NSRangeException"].enumerated() {
  FatalMarker.destination(String(index))
  NSGetUncaughtExceptionHandler()?(NSException(name: NSExceptionName(rawValue: name), reason: "SECRET", userInfo: nil))
}
FatalMarker.destination("bounded")
FatalMarker.write("js:Error " + combined)
`);
    execFileSync('xcrun',['swift',script,directory],{timeout:60000});
    for(let i=0;i<4;i++){
      const marker=readFileSync(join(directory,String(i)),'utf8');
      assert.equal(marker.split(' ')[0],i===3?'ios:NSRangeException':'ios:NSException');
      assert.doesNotMatch(marker,/PRIVATE|SECRET|564321/);
      assert.ok(Buffer.byteLength(marker)<=1500);
    }
    const bytes=readFileSync(join(directory,'bounded')).length;
    assert.ok(bytes>0 && bytes<=1500);
  });

test('cached exception messages cannot masquerade as script positions after redaction',()=>{
  const error=new Error('private\n    at fake (index.bundle:731942:564321)');
  const cached=error.stack;
  assert.ok(cached?.includes('731942:564321'));
  for(const replacement of ['redacted','', 'fake','index.bundle','731942:564321']){
    error.message=replacement;
    assert.equal(jsReason(error),'js:Error');
  }
});

test('JS markers omit even plausible positions in cached stacks and queued reports',()=>{
  const error=new TypeError('private\n    at fake (index.bundle:731942:564321)');
  void error.stack;
  error.message='private';
  assert.equal(jsCategory(error.name),'js:TypeError');
  assert.equal(reportReason('js:TypeError 731942:564321'),'js:TypeError');
  assert.equal(reportReason('js:CustomName 123:456'),'js:Error');
  assert.equal(reportReason('ios:NSException frame:12'),'ios:NSException frame:12');
});

test('abnormal wall clocks stay inside the ledger and wire formats',()=>{
  for(const time of [-1,0,999999999999,10000000000000,NaN]){
    const id=logTime(time)+'-qa';
    assert.match(id,/^\d{13}-qa$/);
    assert.ok(validAction(actionLine('touch',['settings'],time)));
    assert.deepEqual(sessions(['baton-log-'+id+'.1']),[id]);
  }
  assert.deepEqual(sessions(['baton-log-999999999999-qa.2']),['999999999999-qa']);
});
