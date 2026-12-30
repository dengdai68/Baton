import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";

import { askUserInput } from "../../client/contracts/tasks.mjs";
import { coordinateTool } from "./coordinate.mjs";
import { historyTools, resumeExecutionTool, workflowNodesTool } from "./index.mjs";

const socketPath = process.env.BATON_HISTORY_SOCKET;
if (!socketPath) throw new Error("历史查询桥未配置");
const domain = process.argv[2];
const names = {
  baton_platform:['list_employees','read_console'],
  baton_conversation:['list_sessions','read_conversation'],
  baton_task:['list_tasks','read_task','read_collaboration']
}[domain];
const tools = historyTools.filter(tool => names.includes(tool.name)).map(tool=>{
  const id = tool.name === 'read_conversation' ? 'conversationId' : 'taskId';
  if (!tool.inputSchema.properties[id] || process.argv.includes('--current')) return tool;
  return {...tool,inputSchema:{...tool.inputSchema,required:[id]}};
});
if (domain === 'baton_task' && process.argv.includes('--current')) {
  if (process.argv.includes('--leader')) tools.push(workflowNodesTool);
  tools.push(resumeExecutionTool);
  if (process.argv.includes('--ask-user')) tools.push({name:"ask_user",description:"仅执行中的普通任务可批量向人类提问。将 1 至 5 道题一次放入 questions，用户整批答复后继续。返回整批共用的 questionId、sequence 和 questionCount。",inputSchema:askUserInput});
  const coordinate = process.argv.includes('--coordinate') && coordinateTool(process.argv.slice(3));
  if (coordinate) tools.push(coordinate);
}
const server = new Server({name:domain,version:"1.0.0"},{capabilities:{tools:{}}});
server.setRequestHandler(ListToolsRequestSchema,async () => ({tools}));
server.setRequestHandler(CallToolRequestSchema,async request => {
  try {
    if (!tools.some(t => t.name === request.params.name)) throw new Error("未知历史工具");
    const response = await new Promise((resolve,reject) => {
      const req = http.request({socketPath,path:"/query",method:"POST",headers:{"Content-Type":"application/json"}},res => {
        let body=""; res.setEncoding("utf8");
        res.on("data",chunk => { body+=chunk; if (body.length>4000000) req.destroy(new Error("历史结果过大")); });
        res.on("end",() => { try { const value=JSON.parse(body); resolve(value); } catch(error) {reject(error);} });
      });
      req.setTimeout(15000,() => req.destroy(new Error("历史查询超时")));
      req.on("error",reject); req.end(JSON.stringify({tool:request.params.name,args:request.params.arguments || {}}));
    });
    if (response.error) return {isError:true,content:[{type:"text",text:response.error}]};
    return {content:[{type:"text",text:JSON.stringify(response.result)}]};
  } catch (error) { return {isError:true,content:[{type:"text",text:/^历史|^缺少历史|^交付文件|^二进制|^当前入口|^未知历史/.test(error.message) ? error.message : "历史查询桥不可用，请稍后重试"}]}; }
});
await server.connect(new StdioServerTransport());
