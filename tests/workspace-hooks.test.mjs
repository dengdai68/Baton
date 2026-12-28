import test from 'node:test';
import assert from 'node:assert/strict';
import {withWorkspaceHooks,flushWorkspaceScan} from '../server/workspace-hooks.mjs';

function fixture(t) {
  t.mock.timers.enable({apis:['setTimeout']});
  let scans=0, events=0;
  const files={knownWorkingRepositories:()=>[],registerWorkingRepositories:()=>{scans++;}};
  const task={runId:'r'};
  const turn=fn=>withWorkspaceHooks(files,task,{onEvent:()=>events++},({onEvent})=>fn({
    start:(id,name,text)=>onEvent({data:{presentation:'tool',toolUseId:id,toolName:name},content:{fields:{input:{text}}}}),
    end:id=>onEvent({data:{presentation:'tool_result',toolResultId:id}})
  }));
  return {turn,scans:()=>scans,events:()=>events,tick:async ms=>{t.mock.timers.tick(ms);await Promise.resolve();}};
}

test('reads and idle handoffs do not register, events still reach the caller',async t=>{
 const f=fixture(t);
 await f.turn(async ({start,end})=>{
   for(const [name,text] of [['Read','file'],['Bash','{"command":"git -C project status --short | head"}'],['command_execution',"/bin/zsh -lc 'ls -la'"],['mcp__baton_history__current_task','{}']]) {
     start('a',name,text);end('a');
   }
   await f.tick(6000);
 });
 await f.turn(()=>{});
 assert.equal(f.events(),8);assert.equal(f.scans(),0);
});

test('commands debounce for five seconds after completion across parallel members',async t=>{
 const f=fixture(t);
 await f.turn(async a=>f.turn(async b=>{
   a.start('1','Bash','{"command":"git clone repo"}');a.end('1');
   await f.tick(4900);
   b.start('1','command_execution','ls && git init foo');
   await f.tick(6000);assert.equal(f.scans(),0);
   b.end('1');await f.tick(4999);assert.equal(f.scans(),0);
   a.start('2','bash','pwd');a.end('2');
   await f.tick(1);assert.equal(f.scans(),1);
 }));
 await f.tick(6000);assert.equal(f.scans(),1);
});

test('handoff flushes a pending registration exactly once, including interrupted commands',async t=>{
 const f=fixture(t);
 await f.turn(a=>a.start('c','run_shell_command','cat foo > bar'));
 await f.turn(()=>assert.equal(f.scans(),1));
 await f.tick(6000);assert.equal(f.scans(),1);
});

test('registration failures do not change provider outcome',async()=>{
 const files={knownWorkingRepositories(){throw Error('scan failed');},registerWorkingRepositories(){throw Error('scan failed');}};
 assert.equal(await withWorkspaceHooks(files,{}, {},async()=>42),42);
 await assert.rejects(withWorkspaceHooks(files,{}, {},async ({onEvent})=>{
   onEvent({data:{presentation:'tool',toolName:'bash',toolUseId:'a'}});
   throw Error('provider failed');
 }),/provider failed/);
 await flushWorkspaceScan(files);
});
