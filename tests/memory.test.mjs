import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,stat,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {createRunFiles} from '../server/run-files.mjs';
import {employeeMemoryBinding,recallForInvocation} from '../server/memory/binding.mjs';

test('employee paths belong to workspace records; traversal and linked owners are rejected',async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-memory-path-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=createRunFiles({root});
  const first=await files.employeeMemoryDirectory('employee-a');
  const second=await files.employeeMemoryDirectory('employee-b');
  assert.notEqual(first,second);
  assert.equal(await files.employeeMemoryDirectory('employee-a'),first);
  await assert.rejects(files.employeeMemoryDirectory('../employee-b'));
  await symlink(second,join(root,'memory','link'));
  await assert.rejects(files.employeeMemoryDirectory('link'));
});

test('previous employee directory moves as a unit across concurrent bindings', async t => {
  const root=await mkdtemp(join(tmpdir(),'baton-memory-move-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const old=join(root,'employee-memory','sample');
  await mkdir(old,{recursive:true});
  for(const name of ['memory.db','memory.db-wal']) await writeFile(join(old,name),name);
  const files=createRunFiles({root});
  const paths=await Promise.all(Array.from({length:4},()=>files.employeeMemoryDirectory('sample')));
  for(const path of paths) assert.equal(path,join(root,'memory','sample'));
  for(const name of ['memory.db','memory.db-wal']) assert.equal(await readFile(join(paths[0],name),'utf8'),name);
  await assert.rejects(stat(old),{code:'ENOENT'});
});

test('Node MCP stores, recalls, corrects and forgets across employee sessions', {
  skip: !process.env.BATON_MEMORY_MODEL_HOME, timeout:90000
},async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-memory-mcp-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=createRunFiles({root});
  async function run(employee,action,taskId='task-a'){
    const spec=await employeeMemoryBinding(files,employee,{taskId,runId:'fixture',traceId:'trace-1'});
    const transport=new StdioClientTransport({...spec,stderr:'ignore'});
    const client=new Client({name:'baton-memory-test',version:'1'});
    try{
      await client.connect(transport);
      const call=async(name,args)=>{
        const raw=await client.callTool({name,arguments:args});
        assert.ok(!raw.isError,raw.content[0]?.text);
        if (raw.structuredContent) return raw.structuredContent.result ?? raw.structuredContent;
        const values=raw.content.map(row=>JSON.parse(row.text));
        return name==="recall" ? values : values[0];
      };
      return await action(call);
    }finally{await client.close();}
  }
  const content='Baton release runs on Friday.';
  const search=(call,query)=>call('recall',{query,mode:'exact'});
  const a=await run('a',call=>call('remember',{content}));
  const receipts=await Promise.all([1,2].map(()=>run('a',call=>call('remember',{content}))));
  assert.ok(receipts.every(receipt=>receipt.alreadyExists && receipt.id===a.id));
  await run('b',async call=>{
    assert.deepEqual(await search(call,'Friday'),[]);
    const b=await call('remember',{content});
    assert.equal(a.id,b.id);
  });
  await run('a',async call=>{
    const [stored]=await search(call,'Friday');
    assert.equal(stored.content,content);
    assert.equal(stored.source.traceId,'trace-1');
    const corrected=await call('correct',{id:a.id,content:'Baton release runs on Thursday.'});
    assert.deepEqual(await search(call,'Friday'),[]);
    assert.equal((await search(call,'Thursday'))[0].id,corrected.id);
    await call('forget',{id:corrected.id});
    assert.deepEqual(await search(call,'Thursday'),[]);
  });
  await run('a',async call=>{
    await call('remember',{content:'限当前任务使用的海蓝色模板',scope:'context'});
    const expires_at=new Date(Date.now()+800).toISOString();
    await call('remember',{content:'临时测试：报表只保留蓝色列',expires_at});
    assert.equal((await search(call,'海蓝色模板')).length,1);
  });
  await new Promise(resolve=>setTimeout(resolve,850));
  await run('a',async call=>{
    assert.deepEqual(await search(call,'海蓝色模板'),[]);
    assert.deepEqual(await search(call,'报表只保留蓝色列'),[]);
  },'task-b');
  await run('b',async call=>assert.equal((await search(call,'Friday'))[0].content,content));
});


test('offline Chinese model recalls an employee preference in a different task', {
  skip: !process.env.BATON_MEMORY_MODEL_HOME, timeout:60000
}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'baton-memory-semantic-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const files=createRunFiles({root});
  const spec=(employee,taskId)=>employeeMemoryBinding(files,employee,{taskId,runId:taskId,traceId:'example'});
  const client=new Client({name:'baton-chinese-test',version:'1'});
  try{
    await client.connect(new StdioClientTransport({...await spec('a','one'),stderr:'ignore'}));
    for(const content of ['每周五安排软件版本发布。','会议室的墙壁是淡绿色。']){
      const reply=await client.callTool({name:'remember',arguments:{content}});
      assert.ok(!reply.isError,reply.content[0]?.text);
    }
  }finally{await client.close();}
  const question='软件发版排在哪个工作日？';
  const hits=await recallForInvocation(await spec('a','two'),question);
  assert.equal(hits[0]?.content,'每周五安排软件版本发布。',JSON.stringify(hits));
  assert.deepEqual(await recallForInvocation(await spec('b','two'),question),[]);
  assert.deepEqual(await recallForInvocation(await spec('a','two'),'火星上有液态水吗？'),[]);
});
