// Test-only provider helper: call the same per-invocation MCP socket as a real model.
import {readFileSync} from 'node:fs';
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
export const askUserFixture = questions => invokeTool("ask_user", {questions});
export const coordinateFixture = (input,args) => invokeTool(args.mentionAgentIds || args.assignments ? "send_message" : "coordinate",args,
  input.historyMcp.servers.baton_platform.env.BATON_HISTORY_SOCKET);

export async function invokeTool(tool,args,socketPath) {
  if (!socketPath) {
    const index=process.argv.lastIndexOf('--mcp-config');
    if(index<0)throw new Error('Fixture needs the task MCP configuration');
    const config=JSON.parse(await readFile(process.argv[index+1],'utf8'));
    socketPath=config.mcpServers.baton_team?.env.BATON_HISTORY_SOCKET;
    if(!socketPath)throw new Error('No interaction bridge for this invocation');
  }
  const response=await new Promise((resolve,reject)=>{
    const req=request({socketPath,path:'/query',method:'POST',headers:{'Content-Type':'application/json'}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,body}));
    });
    req.on('error',reject);req.end(JSON.stringify({tool,args}));
  });
  if(response.status!==200)throw new Error(response.body);
  return JSON.parse(response.body).result;
}

// CLI fixtures register intent separately from the emitted text.
export async function finishTurn({summary,managerDecision:d,consultation,handoff,decisions}) {
  let args;
  if (d && consultation) args = {action:"submit",question:consultation.question};
  else if (consultation) args = {action:"consult",recipientAgentId:consultation.recipientAgentId,question:consultation.question};
  else if (handoff) return "<mention:"+handoff.recipientAgentId+"/> "+summary;
  else if (d?.wait) args = {action:"wait"};
  else if (d?.nextNodeId === null) args = {action:"submit"};
  else if (d) {
    if (d.unexpected) return summary;
    return (d.assignments ?? [d]).map(item=>'<mention:'+item.nextAgentId+'/> '+(item.instruction || summary)).join('\n');
  }
  if (!d && !consultation && !decisions?.length) {
    const flag = process.argv.indexOf('--append-system-prompt-file');
    const prompt = flag < 0 ? '' : readFileSync(process.argv[flag+1],'utf8');
    const roster = JSON.parse((prompt.split("可咨询角色：")[1] || "[]").split('\n')[0]);
    const manager = roster.find(row=>row.taskRole==="manager");
    if (manager && !prompt.includes('你是此团队 manager（leader）')) return '<mention:'+manager.id+'/> '+summary;
  }
  if (decisions?.length) args = {...(args ?? {action:"record"}),decisions};
  if (args) {
    try { await invokeTool("coordinate",args); }
    catch (error) {
      if (!d?.unexpected && !(d && consultation) && consultation?.recipientAgentId !== 'missing') throw error;
    }
  }
  return summary || consultation?.question || "已完成";
}
