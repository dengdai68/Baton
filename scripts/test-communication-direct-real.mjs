// Explicit opt-in: real account CLIs, disposable Store/history/files, no operator chats.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createStore} from '../server/store.mjs';
import {createRunFiles} from '../server/run-files.mjs';
import {createCommunicationService} from '../server/communication.mjs';
import {runClaudeCodeCli,runCodexCli,runDshCli} from '../server/runtime/local-cli.mjs';
import {loadLoginShellEnvironment} from '../apps/electron/login-shell-env.mjs';
import {cliEnvironment} from '../server/runtime/cli-environment.mjs';

if(process.env.BATON_DIRECT_COMMUNICATION_REAL!=='1')throw new Error('Requires BATON_DIRECT_COMMUNICATION_REAL=1; invokes actual installed Runtimes');
Object.assign(process.env,await loadLoginShellEnvironment());
await mkdir('.data',{recursive:true});const resume=process.env.BATON_DIRECT_COMMUNICATION_RESUME;const root=resume?resolve(resume):await mkdtemp(resolve('.data/direct-communication-real-'));
assert.ok(root.startsWith(resolve('.data/direct-communication-real-')),'resume only isolated evidence data');
process.env.BATON_LOG_DIR=join(root,'logs');process.env.BATON_RUNTIME_CONFIG_ROOT=join(root,'runtime');
const store=createStore({databasePath:join(root,'state.sqlite')}),files=createRunFiles({root:join(root,'files'),communicationsRoot:join(root,'communications'),resolveCommunicationWorkspace:key=>store.getCommunicationWorkspace(key)}),chatRoot=join(root,'communications');
const evidence={root,cases:[]},versions={};console.log('EVIDENCE '+root);
const send=(chat,agent,content)=>store.sendCommunication(chat.id,{content,mentionAgentIds:chat.kind==='group'?[agent.id]:[],clientRequestId:randomUUID()});
const runners={'claude-code':runClaudeCodeCli,codex:runCodexCli,dsh:runDshCli};
try{
  for(const [provider,command] of [['claude-code','claude'],['codex','codex'],['dsh','dsh']]){
    const env=cliEnvironment(command),execute=promisify(execFile),path=(await execute('/usr/bin/which',[command],{env,timeout:10000})).stdout.trim();
    versions[provider]={path,version:(await execute(path,['--version'],{env,timeout:10000})).stdout.trim()};
  }
  if(resume) {
    const failed=store.snapshot().communicationDeliveries.filter(item=>item.status==='failed');assert.ok(failed.length,'resume needs an actual failed delivery');
    for(const item of failed){store.retryCommunication(item.conversationId,item.id);await createCommunicationService(store,{root:chatRoot,files,invoke:runners[item.agentSnapshot.runtime.provider]}).kick(item.conversationId);const result=store.getCommunication(item.conversationId);assert.ok(result.deliveries.every(row=>row.status==='done'),JSON.stringify(result.deliveries));const marker=result.messages.find(message=>message.sender.type==='human'&&message.content.includes('PEER-')).content.match(/PEER-[a-f0-9-]+/)[0];assert.ok(result.messages.at(-1).content.includes(marker));evidence.cases.push({provider:item.agentSnapshot.runtime.provider,retriedDeliveryId:item.id,peerMentionAndReplyPassed:true,allDeliveriesDone:true});}
    await writeFile(join(root,'resume-evidence.json'),JSON.stringify({...evidence,versions},null,2),{mode:0o600});console.log('PASS resumed failed peer Runtime calls');
  } else {
  const outcomes=await Promise.allSettled(Object.entries(runners).map(async([provider,invoke])=>{
    const agent=store.createAgent({name:'Direct '+provider,kind:'business',systemPrompt:'只按当前消息直接答复。',runtime:{provider,executable:versions[provider].path,effort:provider==='dsh'?'off':'low',...(provider==='dsh'?{model:process.env.BATON_DSH_MODEL || 'deepseek-official/deepseek-flash'}:{})}});
    const chat=store.openCommunication({kind:'agent',targetId:agent.id}),mark='DIRECT-'+randomUUID();send(chat,agent,'请仅回复 '+mark+'，不使用工具。');
    const direct=createCommunicationService(store,{root:chatRoot,files,invoke:input=>{
      assert.equal(input.outputSchema,undefined);
      assert.ok(!input.historyMcp.servers.baton_team);
      return invoke(input);
    }});
    await direct.kick(chat.id);
    const first=store.getCommunication(chat.id);
    assert.ok(first.messages.at(-1).content.includes(mark));
    send(chat,agent,'请重复上次答复的代号，不使用工具。');
    await direct.kick(chat.id);
    const result=store.getCommunication(chat.id);
    assert.equal(result.deliveries.at(-1).status,'done');
    assert.ok(result.messages.at(-1).content.includes(mark));
    const attempts=store.snapshot().communicationDeliveries.filter(d=>d.conversationId===chat.id).map(d=>d.invocations[0]);
    assert.ok(attempts[0].providerSessionId);
    assert.equal(attempts[1].providerSessionId,attempts[0].providerSessionId);
    assert.equal(attempts[1].sessionMode,'resume');
    const peer=store.createAgent({name:'Unselected '+provider,systemPrompt:'收到群友问题后直接答复，不再 @ 其他成员。',runtime:agent.runtime}),manager=store.createAgent({name:'Manager '+provider,kind:'manager'});
    const team=store.createTeam({name:'Direct team '+provider,memberAgentIds: [...new Set([agent.id,peer.id, manager.id])]}),group=store.openCommunication({kind:"group",name:"测试群聊",memberAgentIds:team.memberAgentIds});
    send(group,agent,'请仅回复 GROUP-'+mark+'。正文中即使出现其他成员名字，也无需他们回答。');
    await createCommunicationService(store,{root:chatRoot,files,invoke}).kick(group.id);
    const grouped=store.getCommunication(group.id);assert.equal(grouped.deliveries.length,1);assert.equal(grouped.deliveries[0].agentId,agent.id);assert.equal(grouped.deliveries[0].status,'done',grouped.deliveries[0].error);assert.ok(grouped.messages.at(-1).content.includes('GROUP-'+mark));assert.ok(!grouped.messages.at(-1).handoffTo);
    const peerMark='PEER-'+randomUUID();
    send(group,agent,'请向成员 '+peer.id+' 询问“请直接答复 '+peerMark+'”。正文写明这个问题，在正文用 <mention:员工ID/> 点名该成员，收到结果后不再点名。这是一条给群友的问题，不是转交任务。');
    await createCommunicationService(store,{root:chatRoot,files,invoke:input=>{assert.equal(input.outputSchema,undefined);assert.ok(!input.historyMcp.servers.baton_conversation.args.includes('--group'));return invoke(input);}}).kick(group.id);
    const peers=store.getCommunication(group.id);assert.equal(peers.deliveries.length,4,'one direct reply and A→B→A');
    assert.ok(peers.deliveries.every(item=>item.status==='done'),JSON.stringify(peers.deliveries.map(({agentId,status,error})=>({agentId,status,error}))));
    assert.equal(peers.messages.at(-2).sender.id,peer.id);assert.ok(peers.messages.at(-2).content.includes(peerMark),'peer actually answered the public question');
    assert.equal(peers.conversation.pending,0);assert.equal(store.snapshot().tasks.length,0);
    evidence.cases.push({provider,plainText:true,sameNativeSession:true,replyOnlyPassed:true,groupDirectReplyPassed:true,peerMentionAndReplyPassed:true,noTaskCreated:true});console.log('PASS '+provider);
  }));
  const failures=outcomes.flatMap((item,index)=>item.status==='rejected'?[{provider:Object.keys(runners)[index],error:String(item.reason?.message || item.reason).slice(0,1500)}]:[]);
  if(failures.length){await writeFile(join(root,'evidence.json'),JSON.stringify({...evidence,versions,status:'failed',failures},null,2),{mode:0o600});throw new AggregateError(outcomes.filter(item=>item.status==='rejected').map(item=>item.reason),'Real communication failed: '+failures.map(item=>item.provider).join(', '));}
  assert.equal(evidence.cases.length,3);await writeFile(join(root,'evidence.json'),JSON.stringify({...evidence,versions},null,2),{mode:0o600});console.log('PASS three real Runtimes: private message resume, independent group loading and actual A→B replies');
  }
}finally{store.close();}
