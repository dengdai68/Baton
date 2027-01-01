import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile, chmod, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { createFixtureStore as createStore } from "./fixture-store.mjs";
import { historyCommands, communicationVisibility, historyTools } from "../server/history/index.mjs";
import { withHistoryTools, queryHistory } from "../server/history/bridge.mjs";
import { runClaudeCodeCli, runCodexCli, normalizeReplyText } from "../server/runtime/local-cli.mjs";
import { createRunFiles } from "../server/run-files.mjs";

// A clean checkout has no ignored runtime directory; test fixtures own their setup.
await mkdir(new URL("../.data/", import.meta.url), { recursive: true });

const employee="agent_analyst", peer="agent_designer";
const send=(s,c,content,mentionAgentIds=[]) => s.sendCommunication(c,{content,mentionAgentIds,clientRequestId:randomUUID()});
const query=(s,tool,args={},id=employee) => s.historyQuery(id,tool,args);
const privateChat=s => s.openCommunication({kind:"agent",targetId:employee});
const groupChat=s => s.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:s.listTeams().find(team=>team.id===("team_product_delivery")).memberAgentIds});

test("history pages load bounded JSON while session enumeration loads summaries only", (t)=>{
  const state=createStore().snapshot();
  state.communicationConversations=[{id:"large",kind:"agent",targetId:employee,name:"large history"}];
  state.communicationMessages=Array.from({length:250},(_,i)=>({id:`bounded-${i}`,conversationId:"large",content:"正文".repeat(2000)+i,createdAt:"2026-10-01T00:00:00Z"}));
  const h=historyCommands(state);
  h.historyQuery(employee,"list_sessions");
  const reads=[],prepare=DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype,"prepare",function(sql){
    const statement=prepare.call(this,sql),all=statement.all.bind(statement);
    statement.all=(...args)=>{const rows=all(...args); reads.push({sql,rows});return rows;};
    return statement;
  });
  const first=h.historyQuery(employee,"read_conversation",{conversationId:"large",limit:3});
  assert.deepEqual(first.items.map(r=>r.recordId),["bounded-0","bounded-1","bounded-2"]);
  assert.equal(first.hasMore,true);
  const payloadReads=reads.filter(r=>r.rows.some(row=>Object.hasOwn(row,"json")));
  assert.equal(payloadReads.length,1);
  assert.equal(payloadReads[0].rows.length,4,"only one requested page plus lookahead crosses the SQLite boundary");
  assert.ok(reads.some(r=>r.sql.includes("fingerprint") && !r.rows.some(row=>Object.hasOwn(row,"json"))));
  reads.length=0;
  assert.equal(h.historyQuery(employee,"list_sessions",{limit:1}).items[0].conversationId,"large");
  assert.ok(reads.every(r=>r.rows.every(row=>!Object.hasOwn(row,"json")&&!Object.hasOwn(row,"body"))));
  const second=h.historyQuery(employee,"read_conversation",{conversationId:"large",limit:3,cursor:first.nextCursor});
  assert.deepEqual(second.items.map(r=>r.recordId),["bounded-3","bounded-4","bounded-5"]);
});

test("compact history metadata migrates old indexes and rolls back visibility/content changes atomically",async()=>{
  const root=await mkdtemp(new URL("../.data/history-compact-test-",import.meta.url));
  const path=join(root,"state.sqlite"),state=createStore().snapshot();
  state.communicationConversations=[{id:"compact",kind:"team",targetId:"team_product_delivery",name:"before"}];
  state.communicationMessages=[{id:"compact-message",conversationId:"compact",content:"原内容",visibleToAgentIds:[employee],createdAt:"2026-10-01T00:00:00Z"},{id:"changed-legacy",conversationId:"compact",content:"旧内容",visibleToAgentIds:[employee],createdAt:"2026-10-01T00:00:00Z"}];
  let inspection;
  try{
    const original=historyCommands(state,{databasePath:path});
    original.historyQuery(employee,"read_context",{recordId:"compact-message"});
    inspection=new DatabaseSync(path+".history.sqlite");
    const before=inspection.prepare("SELECT id FROM records WHERE key=?").get("compact-message").id;
    inspection.exec("DROP TABLE record_index");
    inspection.exec("CREATE TRIGGER reject_legacy_rewrite BEFORE UPDATE ON records WHEN OLD.key='compact-message' BEGIN SELECT RAISE(ABORT,'unchanged legacy body rewritten'); END");
    state.communicationMessages[1].content="迁移前已变更";
    state.communicationMessages[1].visibleToAgentIds=[peer];
    const h=historyCommands(state,{databasePath:path});
    assert.equal(h.historyQuery(employee,"read_context",{recordId:"compact-message"}).content,"原内容");
    assert.equal(inspection.prepare("SELECT id FROM records WHERE key=?").get("compact-message").id,before);
    assert.equal(h.historyQuery(peer,"read_context",{recordId:"changed-legacy"}).content,"迁移前已变更");
    assert.equal(h.historyQuery(employee,"read_context",{recordId:"changed-legacy"}).content,"迁移前已变更");
    const plan=inspection.prepare("EXPLAIN QUERY PLAN SELECT r.id,r.key,i.fingerprint FROM records r LEFT JOIN record_index i INDEXED BY history_fingerprint_cover ON i.id=r.id").all();
    assert.ok(plan.some(row=>row.detail.includes("COVERING INDEX history_fingerprint_cover")),"fingerprint reconciliation does not fetch the wider metadata table for every row");
    inspection.exec("DROP TRIGGER reject_legacy_rewrite");
    inspection.exec("CREATE TRIGGER reject_compact BEFORE UPDATE ON record_index BEGIN SELECT RAISE(ABORT,'compact rollback'); END");
    state.communicationMessages[0].content="更新内容";
    state.communicationMessages[0].visibleToAgentIds=[peer];
    state.communicationConversations[0].name="after";
    assert.throws(()=>h.historyQuery(peer,"read_context",{recordId:"compact-message"}),/compact rollback/);
    assert.equal(inspection.prepare("SELECT body FROM records WHERE key=?").get("compact-message").body,"原内容");
    assert.equal(inspection.prepare("SELECT count(*) AS n FROM visibility WHERE record=?").get(before).n,0,'known-employee visibility is checked at the query boundary, without a record × employee matrix');
    inspection.exec("DROP TRIGGER reject_compact");
    assert.equal(h.historyQuery(peer,"read_context",{recordId:"compact-message"}).content,"更新内容");
    assert.equal(h.historyQuery(employee,"read_context",{recordId:"compact-message"}).content,"更新内容");
    assert.equal(h.historyQuery(peer,"list_sessions").items[0].title,"after");
    state.communicationMessages=[];
    assert.equal(h.historyQuery(peer,"list_sessions").items.length,0);
    assert.equal(inspection.prepare("SELECT count(*) AS n FROM record_index WHERE id=?").get(before).n,0);
  }finally{inspection?.close();await rm(root,{recursive:true,force:true});}
});

test("database paging applies task/date filters before limiting and keeps session high water",()=>{
  const state=createStore().snapshot();
  state.communicationConversations=Array.from({length:7},(_,i)=>({id:`session-${i}`,kind:"agent",targetId:employee,name:`session ${i}`}));
  state.communicationMessages=state.communicationConversations.flatMap((c,i)=>Array.from({length:4},(_,j)=>({id:`session-message-${i}-${j}`,conversationId:c.id,content:"分页检索",createdAt:i<5?"2026-09-01T00:00:00Z":"2026-10-01T00:00:00Z"})));
  const h=historyCommands(state);
  const args={query:"检索",after:"2026-10-01",before:"2026-10-02",limit:2};
  let page=h.historyQuery(employee,"search_private_chat",args),seen=page.items.map(r=>r.recordId);
  while(page.hasMore){page=h.historyQuery(employee,"search_private_chat",{...args,cursor:page.nextCursor});seen.push(...page.items.map(r=>r.recordId));}
  assert.deepEqual(seen,state.communicationMessages.slice(20).map(m=>m.id));
  assert.throws(()=>h.historyQuery(employee,"search_private_chat",{...args,taskId:"not-a-task"}),/参数/);
  for(const id of ["older","target"]){
    state.tasks.push({id:`task-${id}`,title:id});
    state.runs.push({id:`run-${id}`,taskId:`task-${id}`,participants:[{id:employee,type:"agent"}],startedAt:"2026-10-01T00:00:00Z"});
    state.messages.push(...Array.from({length:7},(_,i)=>({id:`${id}-${i}`,runId:`run-${id}`,recipient:{type:"team"},content:"检索",createdAt:"2026-10-01T00:00:00Z"})));
  }
  const scoped=h.historyQuery(employee,"search_task_activity",{query:"检索",taskId:"task-target",runId:"run-target",limit:2});
  assert.deepEqual(scoped.items.map(r=>r.recordId),["target-0","target-1"]);
  assert.equal(scoped.hasMore,true);
  page=h.historyQuery(employee,"list_sessions",{limit:2});seen=page.items.map(r=>r.conversationId);
  state.communicationConversations.push({id:"later",kind:"agent",targetId:employee});
  state.communicationMessages.push({id:"later-message",conversationId:"later",content:"later"});
  while(page.hasMore){page=h.historyQuery(employee,"list_sessions",{limit:2,cursor:page.nextCursor});seen.push(...page.items.map(r=>r.conversationId));}
  assert.deepEqual(seen,[...Array.from({length:7},(_,i)=>`session-${i}`),"run-older","run-target"]);
});

test("real task E2E retains visible human confirmation and actual history inquiries",async()=>{
 const source=await readFile(new URL("../scripts/test-prompt-e2e.mjs",import.meta.url),"utf8");
 assert.match(source,/data-open-completion-confirm/);assert.match(source,/#ack-completion/);
 assert.match(source,/confirm-completion.*isDisabled/);assert.match(source,/toolResultId.*toolName.*endsWith\('list_tasks'\)/);
 assert.doesNotMatch(source,/api\([^\n]*confirm-completion/);
});

test("keyword search is full-text, Chinese short/literal AND, scoped, and read-only",()=>{
  const s=createStore(), c=privateChat(s), other=s.openCommunication({kind:"agent",targetId:peer});
  const m=send(s,c.id,"需求 ABC 中文短词 测 100% _ ' OR 1=1 --"), before=JSON.stringify(s.snapshot());
  for (const keyword of ["需求","测","abc 需求","100%","_","' OR 1=1 --"]) assert.equal(query(s,"search_private_chat",{query:keyword}).items[0].recordId,m.id);
  assert.equal(query(s,"search_private_chat",{query:"不存在"}).items.length,0);
  assert.equal(query(s,"search_private_chat",{query:"需求",conversationId:other.id}).items.length,0);
  assert.equal(query(s,"search_private_chat",{query:"需求"},peer).items[0].recordId,m.id);
  assert.equal(query(s,"read_conversation",{conversationId:c.id},peer).items[0].recordId,m.id);
  assert.equal(query(s,"read_context",{recordId:m.id},peer).content,m.content);
  assert.equal(JSON.stringify(s.snapshot()),before);
  const record=query(s,"read_context",{recordId:m.id});
  assert.equal(record.conversationId,c.id);assert.equal("sessionId" in record,false);
  assert.notEqual(normalizeReplyText(JSON.stringify(record)),"[REDACTED]");
});

test("all conversation history traverses stable pages, new records don't enter old cursor; long bodies are recoverable",()=>{
  const s=createStore(),c=privateChat(s), ids=[];
  for(let i=0;i<125;i++) ids.push(send(s,c.id,`历史消息 ${i}`).id);
  let page=query(s,"read_conversation",{conversationId:c.id,limit:17}), found=page.items.map(r=>r.recordId);
  const cursor=page.nextCursor;
  const tampered=JSON.parse(Buffer.from(cursor,"base64url").toString());tampered.high++;
  assert.throws(()=>query(s,"read_conversation",{conversationId:c.id,limit:17,cursor:Buffer.from(JSON.stringify(tampered)).toString("base64url")}),/游标/);
  send(s,c.id,"后插入");
  while(page.hasMore){page=query(s,"read_conversation",{conversationId:c.id,limit:17,cursor:page.nextCursor});found.push(...page.items.map(r=>r.recordId));}
  assert.deepEqual(found,ids);
  assert.throws(()=>query(s,"read_conversation",{conversationId:c.id,limit:17,cursor},peer),/游标/);
  assert.throws(()=>query(s,"search_private_chat",{limit:17,cursor}),/游标/);
  const text="全文".repeat(15000)+"末尾关键词", m=send(s,c.id,text);
  assert.equal(query(s,"search_private_chat",{query:"末尾关键词"}).items[0].recordId,m.id);
  let offset=0,reconstructed="";
  do{const chunk=query(s,"read_context",{recordId:m.id,offset,length:1333});reconstructed+=chunk.content;offset=chunk.nextOffset;}while(offset!==null);
  assert.equal(reconstructed,text);
  for(const args of [{agentId:peer},{limit:101},{limit:0},{after:"bad"},{query:"x".repeat(201)},{cursor:"bad"}]) assert.throws(()=>query(s,"search_private_chat",args));
});

test("current group members can read earlier conversation records after joining",()=>{
  const s=createStore(),c=groupChat(s), team=s.listTeams()[0];
  const m=send(s,c.id,"定向但全群可见",[employee]);
  assert.equal(query(s,"search_group_chat",{query:"全群"},peer).items[0].recordId,m.id);
  s.updateCommunication(c.id,{memberAgentIds:team.memberAgentIds.filter(id=>id!==peer)});
  const hidden=send(s,c.id,"离开后的保密内容",[employee]);
  assert.equal(query(s,"search_group_chat",{query:"保密"},peer).items[0].recordId,hidden.id);
  assert.equal(query(s,"read_context",{recordId:m.id},peer).content,m.content);
  s.updateCommunication(c.id,{memberAgentIds:team.memberAgentIds});
  send(s,c.id,"重新加入后提问",[peer]);
  let delivery;
  while((delivery=s.claimCommunication(c.id))) {
    if(delivery.agentId===peer) assert.ok(s.communicationContext(c.id,delivery.id).messages.some(r=>r.id===hidden.id));
    s.completeCommunication(c.id,delivery.id,"答复");
  }
  assert.equal(query(s,"search_group_chat",{query:"保密"},peer).items[0].recordId,hidden.id);
});

test("legacy group history is conservative and explicitly partial",()=>{
  const s=createStore(),c=groupChat(s),m=send(s,c.id,"旧群记录",[employee]);
  const state=s.snapshot(); delete state.communicationMessages[0].visibleToAgentIds;state.communicationConversations[0].kind="team";
  const projection=historyCommands(state);
  assert.deepEqual(communicationVisibility(state,state.communicationConversations[0],state.communicationMessages[0]),[employee]);
  assert.equal(projection.historyQuery(employee,"search_group_chat",{}).items[0].coverage,"legacy_partial");
  assert.equal(projection.historyQuery(peer,"search_group_chat",{}).items[0].recordId,m.id);
  assert.equal(projection.historyQuery(peer,"read_context",{recordId:m.id}).content,m.content);
});

test("response budget reduces page size without losing long messages or Trace events",()=>{
  const s=createStore(),c=privateChat(s),ids=[];
  for(let i=0;i<7;i++)ids.push(send(s,c.id,"长文本".repeat(4000)+i).id);
  let cursor,seen=[];
  do{
    const page=query(s,"read_conversation",{conversationId:c.id,limit:100,...(cursor?{cursor}:{})});
    assert.ok(JSON.stringify(page.items).length<25000);
    seen.push(...page.items.map(m=>m.recordId));cursor=page.nextCursor;
  }while(cursor);
  assert.deepEqual(seen,ids);
  const run=s.createRun(s.listTasks()[0].id),trace=s.createTrace(run.id,{workflowNodeId:"requirements",agentId:employee}),eventIds=[];
  for(let i=0;i<7;i++)eventIds.push(s.addEvent({type:"runtime.event",runId:run.id,actor:{id:employee},message:"执行原文".repeat(3000),data:{traceId:trace.id}}).id);
  cursor=null;seen=[];
  do{
    const page=query(s,"read_trace",{traceId:trace.id,limit:100,...(cursor?{cursor}:{})});seen.push(...page.items.map(m=>m.recordId));cursor=page.nextCursor;
  }while(cursor);
  assert.deepEqual(seen,eventIds);
});

test("task membership, stable manager mapping, own traces, shared artifacts, deletion reconciliation",async()=>{
  const s=createStore(),run=s.createRun(s.listTasks()[0].id), node="requirements";
  const own=s.createTrace(run.id,{workflowNodeId:node,agentId:employee});
  const manager=s.createTrace(run.id,{workflowNodeId:node,agentId:run.manager.id});
  const event=s.addEvent({type:"trace.output",runId:run.id,actor:{id:employee},message:"工具结果".repeat(5000),data:{traceId:own.id}});
  s.addMessage({runId:run.id,content:"团队共享依据"});
  const personal=s.addMessage({runId:run.id,sender:{type:"agent",id:employee},recipientHuman:true,content:"个人澄清"});
  assert.ok(query(s,"search_task_activity",{query:"共享依据"},peer).items.length);
  assert.equal(query(s,"search_task_activity",{query:"个人澄清"},peer).items[0].recordId,personal.id);
  assert.equal(query(s,"read_context",{recordId:personal.id},peer).content,"个人澄清");
  assert.equal(query(s,"read_trace",{traceId:own.id}).items[0].recordId,event.id);
  assert.equal(query(s,"search_task_activity",{query:"工具结果"}).items[0].recordId,event.id);
  assert.equal(query(s,"search_task_activity",{query:"工具结果"},peer).items[0].recordId,event.id);
  assert.ok(query(s,"read_context",{recordId:event.id}).hasMore);
  assert.equal(query(s,"read_trace",{traceId:own.id},peer).items[0].recordId,event.id);
  assert.equal(query(s,"read_trace",{traceId:manager.id},run.manager.sourceAgentId).items.length,0);
  const state=s.snapshot(), artifactContent="abcdef";state.artifacts.push({id:"a",runId:run.id,name:"docs/a.md",storagePath:"safe",sha256:createHash("sha256").update(artifactContent).digest("hex"),bytes:Buffer.byteLength(artifactContent),createdAt:new Date().toISOString()});
  const projection=historyCommands(state);
  let options;
  assert.equal((await queryHistory(projection,peer,"read_artifact",{artifactId:"a",offset:2,length:3},{readArtifactBytes:async(path,input)=>{ assert.equal(path,"safe"); options=input; return Buffer.from(artifactContent); }})).content,"cde");
  assert.deepEqual(options,{expected:{storagePath:"safe",sha256:state.artifacts.at(-1).sha256,bytes:Buffer.byteLength(artifactContent)}});
  await assert.rejects(queryHistory(projection,peer,"read_artifact",{artifactId:"a"},{readArtifactBytes:async()=>{throw new Error("private path");}}),/交付文件/);
  state.runs=[]; state.tasks=[];
  assert.throws(()=>projection.historyQuery(employee,"read_context",{recordId:own.id}),/不可访问/);
});

test("index rebuild/restart and renaming keep stable ownership",async()=>{
  const root=await mkdtemp(new URL("../.data/history-test-", import.meta.url));
  try{
    const databasePath=join(root,"state.sqlite"),s=createStore({databasePath}),c=privateChat(s),m=send(s,c.id,"重启留存");
    query(s,"search_private_chat",{});
    s.updateAgent(employee,{name:"新名字",runtime:{provider:"claude-code",model:"changed"}});
    const reopened=createStore({databasePath});
    assert.equal(query(reopened,"read_context",{recordId:m.id}).content,m.content);
    assert.throws(()=>query(reopened,"read_context",{recordId:m.id},"new-same-name"));
    for(const suffix of ["","-wal","-shm"])await rm(databasePath+".history.sqlite"+suffix,{force:true});
    const rebuilt=createStore({databasePath});
    assert.equal(query(rebuilt,"read_context",{recordId:m.id}).content,m.content);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("Claude checks the complete bridge configuration before spawning", async () => {
  const root=await mkdtemp(new URL("../.data/history-preflight-",import.meta.url));
  try {
    const executable=join(root,"provider.mjs"), configPath=join(root,"bridge.json");
    await writeFile(executable,`#!/usr/bin/env node
import {writeFileSync} from "node:fs";
writeFileSync("started","yes");
console.log(JSON.stringify({type:"system",subtype:"init",mcp_servers:[{name:"extra",status:"connected"}]}));`,{mode:0o755});
    const service={command:process.execPath,args:["adapter.mjs"],env:{SCOPE:"task"}};
    const servers={baton_task:service};
    for (const mcpServers of [{extra:service},{...servers,extra:service},
      {baton_task:{...service,command:"different"}},{baton_task:{...service,args:["different"]}},
      {baton_task:{...service,env:{SCOPE:"different"}}}]) {
      await writeFile(configPath,JSON.stringify({mcpServers}));
      await assert.rejects(runClaudeCodeCli({runtime:{executable},workspacePath:root,traceDirectory:root,
        outputSchema:{},prompt:"test",runId:"preflight",onEvent:async()=>{},historyMcp:{configPath,servers}}),/未选择的 MCP/);
      await assert.rejects(stat(join(root,"started")),{code:"ENOENT"});
    }
  } finally {await rm(root,{recursive:true,force:true});}
});

test("CLI history configuration preserves the exact prompt and is available to both adapters",async()=>{
  const root=await mkdtemp(new URL("../.data/history-cli-test-", import.meta.url));
  try{
    const executable=join(root,"provider.mjs");
    await writeFile(executable,'#!/usr/bin/env node\nconst a=process.argv.slice(2);const fs=await import("node:fs");const path=a[a.indexOf("--mcp-config")+1];console.log(JSON.stringify({type:"result",structured_output:{argv:a,config:JSON.parse(fs.readFileSync(path)),mode:fs.statSync(path).mode&511}}));\n');await chmod(executable,0o755);
    const base={runtime:{executable},workspacePath:root,traceDirectory:root,outputSchema:{},prompt:"exact test prompt",runId:"history-cli",onEvent:async()=>{},historyMcp:{configPath:join(root,"config.json"),servers:{baton_platform:{command:process.execPath,args:["adapter.mjs"],env:{BATON_HISTORY_SOCKET:"private-socket",ELECTRON_RUN_AS_NODE:"1"}}}}};
    const expected={mcpServers:base.historyMcp.servers};
    await writeFile(base.historyMcp.configPath,JSON.stringify(expected));
    const response=await runClaudeCodeCli(base),{argv:args,config,mode}=JSON.parse(response.finalText);
    const snapshot=args.at(-3);
    assert.deepEqual(args.slice(-4),["--mcp-config",snapshot,"--",base.prompt]);
    assert.notEqual(snapshot,base.historyMcp.configPath);
    assert.equal(mode,0o600);
    assert.deepEqual(config,expected);
    await assert.rejects(stat(snapshot),{code:"ENOENT"});
    await writeFile(executable,await readFile(new URL('./codex-cli-fixture.mjs',import.meta.url)));
    await writeFile(join(root,'mode'),'history');
    await runCodexCli({...base,finalPath:join(root,"final.json")});
    const rpc=(await readFile(join(root,'requests.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const codex=rpc.find(r=>r.args?.includes('app-server')).args;
    assert.ok(codex.includes('mcp_servers.baton_platform.command='+JSON.stringify(process.execPath)));
    assert.ok(codex.includes('mcp_servers.baton_platform.env.BATON_HISTORY_SOCKET="private-socket"'));
    assert.ok(codex.includes('mcp_servers.baton_platform.env.ELECTRON_RUN_AS_NODE="1"'), 'packaged history MCP must run Electron as Node, without leaking this flag to the Codex process');
    assert.ok(codex.includes('mcp_servers.baton_platform.required=false'), 'history startup failure must not abort a turn');
    assert.equal(rpc.find(r=>r.method==='turn/start').params.input[0].text,base.prompt);
  }finally{await rm(root,{recursive:true,force:true});}
});

test("unready platform MCP preserves the turn and records missing capabilities",async()=>{
  const root=await mkdtemp(new URL("../.data/history-unready-test-", import.meta.url));
  try {
    const executable=join(root,"provider.mjs");
    const historyMcp={configPath:join(root,"bridge.json"),servers:{baton_platform:{command:process.execPath}}};
    await writeFile(historyMcp.configPath,JSON.stringify({mcpServers:historyMcp.servers}));
    for (const [status,tools,expected] of [["failed",[],"unavailable"],["connected",["Bash"],"connected"]]) {
      const init={type:"system",subtype:"init",mcp_servers:[{name:"baton_platform",status}],tools};
      await writeFile(executable,`#!/usr/bin/env node
console.log(JSON.stringify(${JSON.stringify(init)}));
console.log(JSON.stringify({type:"result",subtype:"success",structured_output:{completed:true}}));`,{mode:0o755});
      const events=[];
      const result=await runClaudeCodeCli({runtime:{executable},workspacePath:root,traceDirectory:root,
        finalPath:join(root,"final.json"),outputSchema:{},prompt:"test",runId:"unready-test",
        onEvent:async event=>events.push(event),historyMcp});
      assert.deepEqual(JSON.parse(result.finalText),{completed:true});
      const [start]=events.filter(event=>event.data.subtype==="init");
      assert.equal(start.data.historyServerStatus,expected);
      assert.equal(start.data.historyToolsAvailable,false);
    }
  }finally{await rm(root,{recursive:true,force:true});}
});

test("filters, session enumeration, archived facts, missing records and binary files",async()=>{
  const s=createStore(),c=privateChat(s),g=groupChat(s);
  const m=send(s,c.id,"过滤日期"), gm=send(s,g.id,"群聊特有",[employee]);
  const sessions=query(s,"list_sessions",{}).items;
  assert.ok(sessions.some(x=>x.conversationId===c.id&&x.kind==="private"));
  assert.ok(sessions.some(x=>x.conversationId===g.id&&x.kind==="group"));
  assert.equal(query(s,"search_group_chat",{conversationId:g.id,query:"特有",after:"2000-01-01",before:"2100-01-01"}).items[0].recordId,gm.id);
  assert.equal(query(s,"search_private_chat",{after:"2100-01-01"}).items.length,0);
  assert.equal(query(s,"search_private_chat",{before:"2000-01-01"}).items.length,0);
  assert.equal(query(s,"read_context",{recordId:m.id,offset:100}).content,"");
  const r=s.createRun(s.listTasks()[0].id),snapshot=s.snapshot();snapshot.tasks.find(t=>t.id===r.taskId).archivedAt=new Date().toISOString();
  snapshot.artifacts.push({id:"binary",runId:r.id,name:"docs/image.png",storagePath:"fixture"});
  const h=historyCommands(snapshot);
  assert.equal(h.historyQuery(employee,"search_task_activity",{runId:r.id}).items[0].recordId,r.id);
  assert.equal(h.historyQuery(employee,"search_task_activity",{taskId:"foreign"}).items.length,0);
  await assert.rejects(queryHistory(h,employee,"read_artifact",{artifactId:"binary"},{readArtifactBytes:async()=>Buffer.from([0,1,2])}),/二进制/);
  assert.throws(()=>query(s,"read_trace",{traceId:m.id}),/不可访问/);
  assert.throws(()=>query(s,"read_artifact",{artifactId:m.id}),/不可访问/);
  assert.throws(()=>query(s,"toString",{}),/参数/);
  assert.throws(()=>query(s,"read_context",{recordId:m.id,length:16001}),/length 最多 16000/);
  assert.throws(()=>query(s,"search_private_chat",{limit:101}),/limit 最多 100/);
  assert.throws(()=>query(s,"read_context",{recordId:m.id,offset:-1}),/参数/);
});

test("real MCP SDK handshake/tool calls bind identity, paginate and clean up after errors",async()=>{
  const s=createStore(),c=privateChat(s),m=send(s,c.id,"MCP真实协议中文"),agent=s.listAgents().find(a=>a.id===employee);
  let path;
  const {communicationPrompt}=await import('../server/prompts.mjs');
  const prompt=communicationPrompt({agent,context:{conversation:c,message:m},messages:[],cwd:'/chat'});
  assert.match(prompt.systemPrompt,/【工具使用】/);
  await withHistoryTools(s,agent,{...prompt,runtime:{},conversationId:c.id},async input=>{
    path=input.historyMcp.configPath;
    assert.equal((await stat(path)).mode & 0o777,0o600);
    const config=JSON.parse(await readFile(path,"utf8"));
    assert.equal(config.mcpServers.baton_platform.alwaysLoad,true);
    assert.deepEqual(Object.keys(config.mcpServers.baton_platform.env),["BATON_HISTORY_SOCKET"]);
    const socket=config.mcpServers.baton_platform.env.BATON_HISTORY_SOCKET;
    assert.ok(socket.startsWith(tmpdir()) || socket.startsWith("/tmp/"));
    assert.ok(Buffer.byteLength(socket)<100,"the invocation socket must remain below the macOS pathname limit");
    const transport=new StdioClientTransport({...input.historyMcp.servers.baton_conversation,stderr:"pipe"});
    const client=new Client({name:"history-test",version:"1"});
    try{
      await client.connect(transport);
      const tools=(await client.listTools()).tools;
      assert.doesNotMatch(input.systemPrompt,/默认查询本次运行|update_workflow_nodes/);
      assert.match(input.systemPrompt,/记忆工具：用 baton_memory/);
      assert.equal(input.historyMcp.servers.baton_memory,undefined);
      assert.match(input.systemPrompt,/会话工具：用 baton_conversation .*核对聊天原文/);
      assert.deepEqual(tools.map(tool=>tool.name).sort(),["list_sessions","read_conversation"]);
      const here=await client.callTool({name:'read_conversation',arguments:{}});
      assert.equal(JSON.parse(here.content[0].text).conversationId,c.id);
      assert.ok((await client.callTool({name:'send_message',arguments:{action:'reply',mentionAgentIds:[]}})).isError);
      const sessions=await client.callTool({name:"list_sessions",arguments:{}});
      const result=JSON.parse(sessions.content[0].text);
      assert.ok(result.items.some(row=>row.conversationId===c.id));
      assert.equal(result.detailTool,'read_conversation');
      assert.ok(!('cli' in result));
      const other=s.openCommunication({kind:'agent',targetId:peer});
      assert.ok((await client.callTool({name:'read_conversation',arguments:{conversationId:other.id}})).isError);
      const group=groupChat(s);
      for(let i=1;i<=21;i++)send(s,group.id,'消息'+i);
      const page=async args=>{
        const response=await client.callTool({name:'read_conversation',arguments:{conversationId:group.id,limit:20,...args}});
        assert.ok(!response.isError,'成员应可读取群聊历史');
        return JSON.parse(response.content[0].text);
      };
      const recent=await page({});
      assert.deepEqual(recent.items.map(row=>row.sequence),Array.from({length:20},(_,i)=>i+2));
      const first=await page({before:recent.nextBefore});
      assert.equal(first.items[0].content,'消息1');
      s.deleteCommunication(group.id);
      const after=await client.callTool({name:'list_sessions',arguments:{}});
      assert.ok(JSON.parse(after.content[0].text).items.some(row=>row.conversationId===group.id));
      const archived=await page({});
      assert.deepEqual(archived,recent);
      assert.deepEqual(await page({before:archived.nextBefore}),first);
      assert.throws(()=>s.getCommunication(group.id),/群聊已删除/);
      assert.throws(()=>send(s,group.id,'不能继续发送'),/群聊已删除/);

      const outside=s.openCommunication({kind:'group',name:'其他群',memberAgentIds:s.listAgents().filter(a=>a.id!==employee).slice(0,2).map(a=>a.id)});
      send(s,outside.id,'其他成员的消息');
      s.deleteCommunication(outside.id);
      const hidden=await client.callTool({name:'read_conversation',arguments:{conversationId:outside.id}});
      assert.equal(hidden.isError,true);
      assert.match(hidden.content[0].text,/不可访问/);
      const read=await client.callTool({name:result.detailTool,arguments:{conversationId:c.id}});
      assert.equal(JSON.parse(read.content[0].text).items[0].content,'MCP真实协议中文');
      assert.ok((await client.callTool({name:'read_conversation',arguments:{conversationId:'unknown'}})).isError);
      for (const [domain,expected] of [['baton_platform',['list_employees','read_console']],['baton_task',['list_tasks','read_collaboration','read_task']]]) {
        const reader=new Client({name:'domain',version:'1'});
        try {
          await reader.connect(new StdioClientTransport({...input.historyMcp.servers[domain],stderr:'pipe'}));
          assert.deepEqual((await reader.listTools()).tools.map(t=>t.name).sort(),expected);
          assert.ok(!(await reader.callTool({name:expected[0],arguments:{}})).isError);
        } finally {await reader.close()}
      }
      const old=await client.callTool({name:"search_private_chat",arguments:{}});
      assert.equal(old.isError,true);
      const denied=await client.callTool({name:"list_tasks",arguments:{agentId:peer}});
      assert.equal(denied.isError,true);
    }finally{await client.close();}
  });
  await assert.rejects(stat(path),/ENOENT/);
  await assert.rejects(withHistoryTools(s,agent,{runtime:{},prompt:"test"},async input=>{path=input.historyMcp.configPath;throw new Error("provider failed");}),/provider failed/);
  await assert.rejects(stat(path),/ENOENT/);
});

test("reserved server name cannot be overridden and concurrent MCP invocations don't mix employee identity",async()=>{
  const root=await mkdtemp(new URL("../.data/history-reserved-test-", import.meta.url));
  const s=createStore(),a=s.listAgents().find(a=>a.id===employee),b=s.listAgents().find(a=>a.id===peer);
  try{
    const reserved=join(root,"reserved.json");await writeFile(reserved,JSON.stringify({mcpServers:{baton_platform:{command:"bad"}}}));
    await assert.rejects(withHistoryTools(s,a,{runtime:{mcpConfigPaths:[reserved]},prompt:"test"},async()=>assert.fail("must not invoke")),/保留/);
    send(s,privateChat(s).id,"员工甲独有");send(s,s.openCommunication({kind:"agent",targetId:peer}).id,"员工乙独有");
    await Promise.all([a,b].map(agent=>withHistoryTools(s,agent,{runtime:{},prompt:"test"},async input=>{
      const client=new Client({name:"parallel-test",version:"1"});
      try{
        await client.connect(new StdioClientTransport({...input.historyMcp.servers.baton_conversation,stderr:"pipe"}));
        const result=await client.callTool({name:"list_sessions",arguments:{}});
        const records=JSON.parse(result.content[0].text).items;
        assert.deepEqual(records.map(record=>record.conversationId),[s.openCommunication({kind:"agent",targetId:agent.id}).id]);
      }finally{await client.close();}
    })));
  }finally{await rm(root,{recursive:true,force:true});}
});

test('durable history watermark updates only new records and resumes after restart',async()=>{
  const root=await mkdtemp(join(tmpdir(),'af-history-watermark-')),databasePath=join(root,'state.sqlite');
  let store=createStore({databasePath}),inspection;
  try{
    const chat=privateChat(store);send(store,chat.id,'first');query(store,'list_sessions');
    inspection=new DatabaseSync(databasePath+'.history.sqlite');
    inspection.exec("CREATE TRIGGER no_old_rewrite BEFORE UPDATE ON records BEGIN SELECT RAISE(ABORT,'unchanged history rewritten'); END");
    const first=inspection.prepare('SELECT count(*) n FROM records').get().n;
    send(store,chat.id,'second');assert.equal(query(store,'read_conversation',{conversationId:chat.id}).items.length,2);
    assert.equal(inspection.prepare('SELECT count(*) n FROM records').get().n,first+1);
    assert.ok(inspection.prepare('SELECT revision FROM history_watermark').get().revision>0);
    store.close();store=createStore({databasePath});assert.equal(query(store,'read_conversation',{conversationId:chat.id}).items.length,2);
    send(store,chat.id,'third');assert.equal(query(store,'read_conversation',{conversationId:chat.id}).items.length,3);
  }finally{store.close();inspection?.close();await rm(root,{recursive:true,force:true});}
});

test('relocated MCP resolves before history preflight and still rejects reserved names without mutating frozen input',async t=>{
 const root=await mkdtemp(join(tmpdir(),'af-history-relocated-')),oldRoot=join(root,'old/runtime-configs'),currentRoot=join(root,'current/runtime-configs'),path=join(oldRoot,'marketplace/proof/mcp.json'),current=join(currentRoot,'marketplace/proof/mcp.json');
 t.after(()=>rm(root,{recursive:true,force:true}));await mkdir(join(currentRoot,'marketplace/proof'),{recursive:true});
 const previous={root:process.env.BATON_RUNTIME_CONFIG_ROOT,aliases:process.env.BATON_RUNTIME_PREVIOUS_ROOTS};
 t.after(()=>{for(const[key,value]of [['BATON_RUNTIME_CONFIG_ROOT',previous.root],['BATON_RUNTIME_PREVIOUS_ROOTS',previous.aliases]])if(value===undefined)delete process.env[key];else process.env[key]=value;});
 process.env.BATON_RUNTIME_CONFIG_ROOT=currentRoot;process.env.BATON_RUNTIME_PREVIOUS_ROOTS=JSON.stringify([oldRoot]);
 const s=createStore(),agent=s.listAgents().find(a=>a.id===employee),input={runtime:{mcpConfigPaths:[path],extensionManifest:[{kind:'mcp',path,sha256:'frozen'}]},prompt:'test'};
 const original=structuredClone(input);await writeFile(current,JSON.stringify({mcpServers:{proof:{command:'unused'}}}));
 await withHistoryTools(s,agent,input,async prepared=>{assert.equal(prepared.runtime.mcpConfigPaths[0],current);assert.equal(prepared.runtime.extensionManifest[0].path,current);assert.equal(prepared.runtime.extensionManifest[0].sha256,'frozen');});assert.deepEqual(input,original);
 await writeFile(current,JSON.stringify({mcpServers:{baton_platform:{command:'unused'}}}));await assert.rejects(withHistoryTools(s,agent,input,async()=>assert.fail('reserved server must not invoke provider')),/保留/);
});


test("read_console reads only the caller's own task console, oldest first, with a pinned cursor and execution overview", async () => {
  const root = await mkdtemp(join(tmpdir(), 'af-history-console-'));
  const s = createStore({ databasePath: join(root, 'state.sqlite') }), files = createRunFiles({ root: join(root, 'records') });
  try {
    const run = s.createRun(s.listTasks()[0].id), node = s.getRunTask(run.id).workflowSnapshot.nodes[0].id;
    const mine = s.createTrace(run.id, { agentId: employee, workflowNodeId: node }), other = s.createTrace(run.id, { agentId: peer, workflowNodeId: node });
    const record = async (trace, actor, type, data) => {
      const contentRef = data.content ? await files.writeConsoleContent(run.id, trace.id, data.content) : null;
      return s.addEvent({ type, runId: run.id, actor: { type: 'agent', id: actor, name: actor }, message: data.message || '', data: { traceId: trace.id, ...(data.data || {}), ...(contentRef ? { auditVersion: 2, contentRef } : {}) } });
    };
    // The envelope in `data.data` is what the store persists; `data.content` is the Run Files body.
    s.completeTrace(mine.id, { status: 'completed' });
    const first = await record(mine, employee, 'runtime.event', { message: `执行 · assistant: 先梳理目标`, data: { providerEventType: 'assistant', presentation: 'output' }, content: { version: 1, fields: { text: { text: '先梳理目标，列出步骤', truncated: false, redacted: false } } } });
    await record(other, peer, 'runtime.event', { message: '别人的工具', data: { providerEventType: 'tool', presentation: 'tool', toolName: 'Bash' }, content: { version: 1, fields: { input: { text: 'echo 别人', truncated: false, redacted: false } } } });
    const boundary = await record(mine, employee, 'session.reset', { message: '原生会话不可用，下次创建新会话并先回顾控制台历史；已确认的平台消息不重放。', data: { reason: 'lost' } });
    const last = await record(mine, employee, 'runtime.event', { message: '执行 · tool: 调用', data: { providerEventType: 'tool', presentation: 'tool', toolName: 'Read', status: 'running' }, content: { version: 1, fields: { input: { text: '读取 docs/brief.md', truncated: false, redacted: false } } } });
    const page = await queryHistory(s, employee, 'read_console', { runId: run.id, from:'start', limit: 2 }, files);
    const precise = await queryHistory(s,employee,'read_console',{traceId:mine.id},files);
    assert.equal(precise.order,'newest_first');
    assert.equal(precise.scope.traceId,mine.id);
    assert.deepEqual(precise.items.map(item=>item.eventId),[last.id,boundary.id,first.id]);
    assert.throws(()=>query(s,'read_console',{traceId:other.id}),/不可访问/);
    assert.throws(()=>query(s,'read_console',{traceId:mine.id,runId:run.id}),/参数无效/);
    assert.throws(()=>query(s,'read_console',{traceId:mine.id,cursor:page.nextCursor,from:'start'}),/游标无效/);
    const large = {readConsoleContent:async()=>({fields:Object.fromEntries(['text','thinking','input','output'].map(k=>[k,{text:'x'.repeat(4000)}]))})};
    const partial = await queryHistory(s,employee,'read_console',{traceId:mine.id},large);
    assert.ok(partial.hasMore && partial.nextCursor);
    const rest = await queryHistory(s,employee,'read_console',{traceId:mine.id,cursor:partial.nextCursor},large);
    assert.deepEqual([...partial.items,...rest.items].map(i=>i.eventId),precise.items.map(i=>i.eventId));
    assert.equal(page.scope.kind, 'task'); assert.equal(page.order, 'oldest_first');
    assert.deepEqual(page.items.map(item => item.eventId), [first.id, boundary.id], 'only my records, in order');
    assert.equal(page.items[0].kind, 'output'); assert.equal(page.items[0].content.text.text, '先梳理目标，列出步骤');
    assert.equal(page.items[0].message, '先梳理目标', 'the audit envelope is removed');
    assert.equal(page.items[1].kind, 'lifecycle'); assert.equal(page.items[1].type, 'session.reset');
    assert.equal(page.executions.total, 1, 'the overview lists only my executions'); assert.equal(page.executions.items[0].traceId, mine.id);
    assert.equal(page.hasMore, true);
    s.addEvent({ type: 'runtime.event', runId: run.id, actor: { id: employee }, message: 'after cursor', data: { traceId: mine.id, auditVersion: 2, providerEventType: 'assistant', presentation: 'output', contentRef: last.data.contentRef } });
    const second = await queryHistory(s, employee, 'read_console', { runId: run.id, from:'start', cursor: page.nextCursor, limit: 2 }, files);
    assert.deepEqual(second.items.map(item => item.eventId), [last.id], 'the pinned cursor does not shift with new records');
    assert.equal(second.hasMore, false); assert.equal(second.items[0].toolName, 'Read');
    const latest = await queryHistory(s, employee, 'read_console', { runId: run.id, from: 'latest', limit: 1 }, files);
    assert.equal(latest.order, 'newest_first'); assert.notEqual(latest.items[0].eventId, first.id);
    assert.throws(() => query(s, 'read_console', { runId: run.id, conversationId: 'chat_x' }), /历史查询参数无效/);
    assert.throws(() => query(s, 'read_console', {}), /缺少历史查询标识/);
    assert.throws(() => query(s, 'read_console', { runId: 'run_missing' }), /不存在或不可访问/);
    assert.throws(() => query(s, 'read_console', { runId: run.id, cursor: 'not-a-cursor' }), /历史游标无效/);
  } finally { s.close(); await rm(root, { recursive: true, force: true }); }
});

test("read_console keeps members out of each other's records and pages own conversation console with content from Run Files", async () => {
  const root = await mkdtemp(join(tmpdir(), 'af-history-console-chat-'));
  const s = createStore({ databasePath: join(root, 'state.sqlite') }), files = createRunFiles({ root: join(root, 'records'), communicationsRoot: join(root, 'communications'), resolveCommunicationWorkspace: key => s.getCommunicationWorkspace(key) });
  try {
    const chat = privateChat(s), message = send(s, chat.id, '需要我做的事');
    const delivery = s.claimCommunication(chat.id);
    const session = s.prepareCommunicationSession(chat.id, delivery.id, s.getCommunicationWorkspace(chat.id));
    s.confirmCommunicationSession(chat.id, delivery.id, session.sessionId);
    const reference = await files.writeCommunicationContent(chat.id, delivery.id, delivery.attempts, { version: 1, fields: { text: { text: '本轮我先确认需求', truncated: false, redacted: false } } });
    s.appendCommunicationEvent(chat.id, delivery.id, { providerEventType: 'assistant', message: '本轮我先确认需求', data: { auditVersion: 2, presentation: 'output', contentRef: reference } });
    s.appendCommunicationEvent(chat.id, delivery.id, { providerEventType: 'prompt.snapshot', data: { contentRef: reference } });
    s.completeCommunication(chat.id, delivery.id, '已经确认');
    const page = await queryHistory(s, employee, 'read_console', { conversationId: chat.id, from:'start' }, files);
    console.log('read_console conversation', JSON.stringify(page.items.map(item => [item.type, item.kind, item.hasContent])));
    assert.equal(page.scope.kind, 'private'); assert.equal(page.items.length, 3, 'the prompt snapshot stays out');
    assert.deepEqual(page.items.map(item => item.type), ['started', 'assistant', 'completed']);
    assert.equal(page.items[0].kind, 'lifecycle');
    assert.equal(page.items[1].content.text.text, '本轮我先确认需求'); assert.equal(page.items[1].deliveryId, delivery.id);
    await assert.rejects(queryHistory(s, peer, 'read_console', { conversationId: chat.id }, files), /不存在或不可访问/, 'a non-member cannot read it');
  } finally { s.close(); await rm(root, { recursive: true, force: true }); }
});

test("employee directories isolate stable manager and participant identities, deduplicate runs and paginate", () => {
  const state = {agents:[{id:"manager"},{id:"worker"},{id:"other"}], communicationConversations:[
    {id:"group",kind:"group",memberAgentIds:["worker"],name:"group"},
    {id:"private",kind:"agent",targetId:"other",name:"private"}
  ], tasks:[
    {id:"draft",status:"backlog",memberAgentIds:["worker"]},
    {id:"old",status:"completed"}, {id:"foreign",memberAgentIds:["other"]}
  ], runs:["r1","r2"].map((id,index)=>({id,taskId:"old",startedAt:String(index),participants:[
    {id:"frozen-manager",type:"agent",sourceAgentId:"manager"}, {id:"worker",type:"agent"}
  ]}))};
  const h=historyCommands(state);
  try {
    h.currentTaskQuery = (runId,taskId,memberId,tool)=>({runId,taskId,memberId,tool});
    const here={taskId:'old',runId:'r1'};
    for(const tool of ['read_task','read_collaboration']){
      const read=(args,ctx)=>h.employeeHistoryDetail('manager',tool,args,ctx);
      assert.equal(read({},here).runId,'r1');
      assert.equal(read({taskId:'old'}).runId,'r2');
      assert.equal(read({taskId:'old',runId:'r1'}).memberId,'frozen-manager');
      assert.throws(()=>read({}),/参数无效/);
      assert.throws(()=>read({taskId:'foreign'},here),/不可访问/);
      assert.throws(()=>read({taskId:'foreign',runId:'r1'}),/不可访问/);
      assert.throws(()=>read({taskId:'old',agentId:'worker'}),/参数无效/);
    }
    assert.throws(()=>h.employeeHistoryDetail('worker','read_task',{taskId:'draft',limit:1}),/参数无效/);
    assert.deepEqual(h.employeeHistoryDetail('worker','read_collaboration',{taskId:'draft'}).items,[]);
    assert.deepEqual(h.employeeHistoryList("manager","list_tasks").items.map(x=>[x.taskId,x.runId]),[["old","r2"]]);
    const first=h.employeeHistoryList("worker","list_tasks",{limit:1});
    const second=h.employeeHistoryList("worker","list_tasks",{limit:1,page:2});
    assert.ok(first.hasMore && !second.hasMore);
    assert.deepEqual([first,second].flatMap(p=>p.items.map(x=>x.taskId)).sort(),["draft","old"]);
    assert.deepEqual(h.employeeHistoryList("worker","list_sessions").items.map(x=>x.conversationId),["group"]);
    assert.deepEqual(h.employeeHistoryList("manager","list_sessions").items,[]);
    assert.throws(()=>h.employeeHistoryList("foreign","list_tasks"),/不可访问/);
    assert.throws(()=>h.employeeHistoryList("manager","list_tasks",{page:0}),/分页/);
  } finally {h.closeHistory();}
});

test('task MCP binds the current run, reads live work and pages only public messages',async t=>{
  const store=createStore(); t.after(()=>store.close());
  const task=store.listTasks()[0], run=store.createRun(task.id);
  store.updateRun(run.id,{status:'running'});
  const delivery=store.enqueueDispatch(run.id,{recipientAgentId:run.manager.id,workflowNodeId:'requirements',purpose:'manager'});
  store.claimDispatch(run.id);
  const trace=store.createTrace(run.id,{agentId:run.manager.id,workflowNodeId:'requirements'});
  store.attachDispatchTrace(delivery.id,trace.id);
  const add=content=>store.addMessage({runId:run.id,sender:{type:'human',id:'human_operator',name:'用户'},content});
  add('older');
  const {taskPrompt} = await import('../server/prompts.mjs');
  const prompt = taskPrompt({task,run,agent:run.manager,delivery,trace,roster:run.participants,
    workflowContext:{path:'/workflow.md'},messages:[],session:{},cwd:task.workspacePath});
  await withHistoryTools(store,run.manager,{...prompt,taskId:task.id,runId:run.id,traceId:trace.id,runtime:{}},async input=>{
    assert.match(input.systemPrompt,/【工作流】\n本轮冻结工作流文件：.*\n.*update_workflow_nodes.*\n\n【执行环境】[^]*【工具使用】\n只调用本轮可用的工具。\n平台工具：用 baton_platform/);
    assert.match(input.systemPrompt,/任务工具：用 baton_task .*默认查询本次运行/);
    const client=new Client({name:'current-test',version:'1'});
    try{
      const {command,args,env}=input.historyMcp.servers.baton_task;
      await client.connect(new StdioClientTransport({command,args,env,stderr:'pipe'}));
      const names=(await client.listTools()).tools.map(x=>x.name).sort();
      assert.doesNotMatch(input.systemPrompt.split('【工具使用】')[1],/list_tasks|read_task|read_collaboration/);
      assert.deepEqual(names,['list_tasks','read_collaboration','read_task','resume_execution','update_workflow_nodes']);
      const query=async(name,args={})=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
      const detail=await query('read_task',{taskId:task.id,runId:run.id});
      assert.equal(detail.objective,task.objective);
      assert.ok(!('items' in detail));
      assert.equal((await query('read_collaboration',{taskId:task.id,runId:run.id})).items.at(-1).content,'older');
      assert.ok((await client.callTool({name:'read_task',arguments:{taskId:task.id,runId:'unknown'}})).isError);
      const status=await query('read_task');
      assert.ok(status.nodes.some(n=>n.id==='requirements'));
      const update = args=>client.callTool({name:'update_workflow_nodes',arguments:args});
      const [first, second] = status.nodes;
      assert.ok(status.nodes.every(n=>n.status==='pending'));
      const a = {nodeId:first.id,status:'running'}, b = {nodeId:second.id,status:'running'};
      for (const args of [{nodeId:first.id},{nodes:[]},{nodes:[a,a]},{nodes:[a,{...b,nodeId:'unknown'}]},
        {nodes:[a,{...b,status:'invalid'}]},{nodes:[a,{...b,other:true}]},{nodes:[a],runId:'other'},{nodes:[a],reason:' '}])
        assert.equal((await update(args)).isError,true);
      assert.deepEqual((await query('read_task')).nodes,status.nodes);
      const write = nodes=>query('update_workflow_nodes',{nodes,reason:'核对需求'});
      assert.deepEqual(await write([a,b]),{nodes:[a,b]});
      const states = async()=> (await query('read_task')).nodes.slice(0,2).map(n=>n.status);
      assert.deepEqual(await states(),['running','running']);
      await write([{...a,status:'completed'}]);
      assert.deepEqual(await states(),['completed','running']);
      await write([a,{...b,status:'blocked'}]);
      assert.deepEqual(await states(),['running','blocked']);
      await write(status.nodes.map(({id})=>({nodeId:id,status:'completed'})));
      assert.equal((await query('read_task')).status,status.status);
      assert.equal(status.members.find(m=>m.id===run.manager.id).status,'running');
      assert.doesNotMatch(JSON.stringify(status),/systemPrompt|runtime|credential|environment/);
      assert.equal((await client.callTool({name:'read_task',arguments:{runId:'other'}})).isError,true);
      add('newer');
      const page=await query('read_collaboration',{limit:1});
      assert.equal(page.items[0].content,'newer');assert.ok(page.hasMore);
      const previous=await query('read_collaboration',{before:page.nextBefore,limit:1});
      assert.equal(previous.items[0].content,'older');
      assert.equal(page.items[0].sequence, previous.items[0].sequence+1);
      assert.equal((await client.callTool({name:'read_collaboration',arguments:{limit:21}})).isError,true);
      store.completeTrace(trace.id);store.completeDispatch(delivery.id);
      assert.equal((await update({nodeId:'requirements'})).isError,true);
      assert.equal((await query('read_task')).members.find(m=>m.id===run.manager.id).status,'idle');
    }finally{await client.close()}
  });
});

test('workflow progress stays with the leader across assignments and is not writable by members',async t=>{
  const store=createStore(); t.after(()=>store.close());
  const task=store.listTasks()[0], run=store.createRun(task.id);
  const [first,second]=task.workflowSnapshot.nodes;
  const worker=store.getRunAgent(run.id,'agent_analyst');
  const leaderTrace=store.createTrace(run.id,{agentId:run.manager.id,workflowNodeId:first.id,type:'manager'});
  const memberTrace=store.createTrace(run.id,{agentId:worker.id,workflowNodeId:second.id});
  const batch={nodes:[{nodeId:first.id,status:'skipped'}]};
  store.updateWorkflowNodes(run.id,task.id,run.manager.id,leaderTrace.id,batch);
  assert.equal(store.listDispatches(run.id).length,0);
  store.enqueueManagerAssignments(run.id,{id:'leader-assignment',recipientAgentId:run.manager.id},[
    {nextNodeId:second.id,nextAgentId:worker.id,instruction:'核对材料'}
  ]);
  assert.deepEqual(store.getRun(run.id).workflowNodeStatuses,{[first.id]:"skipped"});
  assert.throws(()=>store.updateWorkflowNodes(run.id,task.id,worker.id,memberTrace.id,batch));
  assert.throws(()=>store.updateWorkflowNodes(run.id,task.id,run.manager.id,memberTrace.id,batch));
  const {taskPrompt}=await import('../server/prompts.mjs');
  const prompt=taskPrompt({task,run,agent:worker,delivery:{purpose:'node'},node:second,trace:memberTrace,
    roster:run.participants,messages:[],session:{},cwd:task.workspacePath});
  assert.match(prompt.systemPrompt,/【工具使用】/);
  await withHistoryTools(store,worker,{...prompt,taskId:task.id,runId:run.id,traceId:memberTrace.id,runtime:{}},async input=>{
    assert.doesNotMatch(input.systemPrompt,/update_workflow_nodes/);
    const {command,args,env}=input.historyMcp.servers.baton_task;
    const client=new Client({name:'member-test',version:'1'});
    try {
      await client.connect(new StdioClientTransport({command,args,env,stderr:'pipe'}));
      const tools=(await client.listTools()).tools;
      assert.ok(!tools.some(t=>t.name==='update_workflow_nodes'));
      assert.match(input.systemPrompt,/任务工具：用 baton_task .*协作记录/);
      assert.ok((await client.callTool({name:'update_workflow_nodes',arguments:batch})).isError);
    } finally {await client.close()}
  });
  store.waitForHuman(run.id,second.id,'question');
  assert.deepEqual(store.getRun(run.id).workflowNodeStatuses,{[first.id]:"skipped"});
  assert.equal(store.getRun(run.id).waitingNodeId,second.id);
});

test('workflow progress and the batch event survive a restart, stale leader calls cannot overwrite them', async t => {
  const root = await mkdtemp(join(tmpdir(), 'baton-node-progress-'));
  const databasePath = join(root, 'state.sqlite');
  let store = createStore({ databasePath });
  t.after(async () => { store.close(); await rm(root, { recursive:true, force:true }); });
  const task = store.listTasks()[0], run = store.createRun(task.id);
  const [a,b,c] = task.workflowSnapshot.nodes.map(node => node.id);
  const trace = store.createTrace(run.id, { agentId:run.manager.id, workflowNodeId:a, type:'manager' });
  const update = nodes => store.updateWorkflowNodes(run.id, task.id, run.manager.id, trace.id, { nodes });
  const nodes = [a,b,c].map(nodeId => ({ nodeId, status:nodeId === c ? 'running' : 'completed' }));
  update(nodes);
  store.completeTrace(trace.id);
  assert.throws(() => update([{ nodeId:a, status:'pending' }]), /负责人/);
  store.close();
  store = createStore({ databasePath });
  const workspace = store.getRunWorkspace(run.id);
  const summary=store.queryDirectory('tasks').items.find(item=>item.id===task.id).workflowSnapshot;
  assert.deepEqual(summary.active,[{id:c,title:task.workflowSnapshot.nodes[2].title,status:'running'}]);
  assert.equal('nodes' in summary,false);
  assert.deepEqual(workspace.run.workflowNodeStatuses, { [a]:'completed', [b]:'completed', [c]:'running' });
  assert.deepEqual(workspace.events.filter(e => e.type === 'workflow.nodes_updated').map(e => e.data.nodes), [nodes]);
});
