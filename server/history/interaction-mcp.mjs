import { coordinateTool } from "./coordinate.mjs";
import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { askUserInput } from "../../client/contracts/tasks.mjs";

const socketPath = process.env.BATON_HISTORY_SOCKET;
if (!socketPath) throw new Error("用户交互桥未配置");
const tools = [];
if (process.argv.includes('--ask-user')) tools.push({name:"ask_user",description:"普通任务可批量向用户提问。将 1 至 5 道题一次放入 questions，用户整批答复后继续。返回整批共用的 questionId、sequence 和 questionCount。",inputSchema:askUserInput});
if (process.argv.includes('--coordinate')) tools.push(coordinateTool(process.argv.slice(2)));
const server = new Server({name:"baton_team",version:"1.0.0"},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools}));
server.setRequestHandler(CallToolRequestSchema,async request=>{
  try {
    if (!tools.some(tool=>tool.name===request.params.name)) throw new Error('未知交互工具');
    const result = await new Promise((resolve,reject)=>{
      const req = http.request({socketPath,path:'/query',method:'POST',headers:{'Content-Type':'application/json'}},res=>{
        let body='';res.setEncoding('utf8');
        res.on('data',chunk=>{body+=chunk;if(body.length>100000)req.destroy(new Error('交互结果过大'));});
        res.on('end',()=>{try{const value=JSON.parse(body);value.error?reject(new Error(value.error)):resolve(value.result);}catch(error){reject(error);}});
      });
      req.setTimeout(15000,()=>req.destroy(new Error('交互登记超时')));
      req.on('error',reject);req.end(JSON.stringify({tool:request.params.name,args:request.params.arguments||{}}));
    });
    return {content:[{type:'text',text:JSON.stringify(result)}]};
  } catch(error) {return {isError:true,content:[{type:'text',text:error.message}]};}
});
await server.connect(new StdioServerTransport());
