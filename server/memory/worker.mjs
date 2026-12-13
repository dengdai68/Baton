// One stdio server per invocation. Employee, database and scope are host-bound.
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {z} from 'zod';
import {memoryStore} from './store.mjs';

process.umask(0o077);
const server=new McpServer({name:'baton_memory',version:'1.0.0'});
let store;
const id=z.string().regex(/^[a-f0-9]{64}$/), content=z.string().min(1).max(2000);
const tools=[
  ['remember','Save a confirmed fact or preference.',{content,scope:z.enum(['employee','context']).optional(),expires_at:z.string().nullable().optional()}],
  ['recall','Retrieve current memories by exact text or semantic similarity.',{query:z.string().min(1).max(500),mode:z.enum(['exact','hybrid']).optional()}],
  ['correct','Replace an existing fact and retain its provenance.',{id,content}],
  ['forget','Forget an existing memory.',{id}]
];
for(const [name,description,inputSchema] of tools){
  server.registerTool(name,{description,inputSchema:z.object(inputSchema).strict()},async args=>{
    store ??= memoryStore(process.env.MCP_MEMORY_SQLITE_PATH,process.env.BATON_MEMORY_CONTEXT,JSON.parse(process.env.BATON_MEMORY_SOURCE));
    const result=await store.execute(name,args);
    return {content:[{type:'text',text:JSON.stringify(result)}],structuredContent:{result}};
  });
}
server.server.onclose=()=>store?.close();
await server.connect(new StdioServerTransport());
