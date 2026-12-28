import http from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { ListToolsRequestSchema, CallToolRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { historyTools, currentTaskTools, workflowNodesTool, historyToolInstructions } from "./index.mjs";

const socketPath = process.env.BATON_HISTORY_SOCKET;
if (!socketPath) throw new Error("历史查询桥未配置");
const tools = process.argv.includes('--task') ? [...historyTools,...currentTaskTools] : historyTools;
const leader = process.argv.includes('--task') && process.argv.includes('--leader');
if (leader) tools.push(workflowNodesTool);
const server = new Server({name:"baton-history",version:"1.0.0"},{capabilities:{tools:{}},instructions:leader ? historyToolInstructions + " 负责人另可用 update_workflow_nodes 批量更新工作流节点状态。" : historyToolInstructions});
server.setRequestHandler(ListToolsRequestSchema,async () => ({tools}));
server.setRequestHandler(CallToolRequestSchema,async request => {
  try {
    if (!tools.some(t => t.name === request.params.name)) throw new Error("未知历史工具");
    const result = await new Promise((resolve,reject) => {
      const req = http.request({socketPath,path:"/query",method:"POST",headers:{"Content-Type":"application/json"}},res => {
        let body=""; res.setEncoding("utf8");
        res.on("data",chunk => { body+=chunk; if (body.length>4000000) req.destroy(new Error("历史结果过大")); });
        res.on("end",() => { try { const value=JSON.parse(body); value.error ? reject(new Error(value.error)) : resolve(value.result); } catch(error) {reject(error);} });
      });
      req.setTimeout(15000,() => req.destroy(new Error("历史查询超时")));
      req.on("error",reject); req.end(JSON.stringify({tool:request.params.name,args:request.params.arguments || {}}));
    });
    return {content:[{type:"text",text:JSON.stringify(result)}]};
  } catch (error) { return {isError:true,content:[{type:"text",text:/^历史|^缺少历史|^交付文件|^二进制|^当前入口|^未知历史/.test(error.message) ? error.message : "历史查询桥不可用，请稍后重试"}]}; }
});
await server.connect(new StdioServerTransport());
