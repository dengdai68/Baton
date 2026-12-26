// Test-only provider helper: call the same per-invocation MCP socket as a real model.
import { request } from 'node:http';
import { readFile } from 'node:fs/promises';
export async function askUserFixture(questions) {
  const index=process.argv.lastIndexOf('--mcp-config');
  if(index<0)throw new Error('Fixture needs the task MCP configuration');
  const config=JSON.parse(await readFile(process.argv[index+1],'utf8'));
  const socketPath=config.mcpServers.baton_interaction?.env.BATON_HISTORY_SOCKET;
  if(!socketPath)throw new Error('This invocation is not allowed to ask a human');
  const response=await new Promise((resolve,reject)=>{
    const req=request({socketPath,path:'/query',method:'POST',headers:{'Content-Type':'application/json'}},res=>{
      let body='';res.setEncoding('utf8');res.on('data',chunk=>body+=chunk);res.on('end',()=>resolve({status:res.statusCode,body}));
    });
    req.on('error',reject);req.end(JSON.stringify({tool:'ask_user',args:{questions}}));
  });
  if(response.status!==200)throw new Error(response.body);
  return JSON.parse(response.body).result;
}
