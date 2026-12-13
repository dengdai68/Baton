// Only the host chooses the workspace, employee and invocation provenance.
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function employeeMemoryBinding(files, agentId, input) {
  if (!files?.employeeMemoryDirectory) return null;
  const root = await files.employeeMemoryDirectory(agentId);
  const sourceRoot = fileURLToPath(new URL('../../', import.meta.url));
  const bundled = sourceRoot.endsWith('/app.asar/');
  const modelDirectory = bundled ? join(sourceRoot,'..','memory')
    : resolve(process.env.BATON_MEMORY_MODEL_HOME || join(sourceRoot,'.data','memory-model'));
  return {
    command: process.env.BATON_ELECTRON_NODE || process.execPath,
    args: [fileURLToPath(new URL('./worker.mjs', import.meta.url))],
    env: {
      ...(process.versions.electron || process.env.BATON_ELECTRON_NODE ? {ELECTRON_RUN_AS_NODE:'1'} : {}),
      MCP_AGENT_ID: agentId, MCP_MEMORY_SQLITE_PATH: join(root, "memory.db"),
      BATON_MEMORY_CONTEXT: input.taskId || input.runId,
      BATON_MEMORY_MODEL_HOME: modelDirectory,
      BATON_MEMORY_SOURCE: JSON.stringify({runId:input.runId,traceId:input.traceId,executionKey:input.executionKey})
    }
  };
}

// Consult existing memories on meaningful input only. Fresh employees have no worker startup cost.
export async function recallForInvocation(server, query) {
  if (!server || !query?.trim()) return [];
  const exists = await stat(server.env.MCP_MEMORY_SQLITE_PATH).catch(() => null);
  if (!exists?.isFile()) return [];
  const client = new Client({name:"baton-recall",version:"1"});
  const transport = new StdioClientTransport({...server,stderr:"ignore"});
  const signal = AbortSignal.timeout(10000);
  try {
    await client.connect(transport,{signal});
    const result = await client.callTool({name:"recall",arguments:{query:query.trim().slice(0,500),mode:"hybrid"}},undefined,{signal});
    if (result.isError) return [];
    const rows = result.structuredContent?.result ?? result.content.map(item=>JSON.parse(item.text));
    return rows.filter(row=>typeof row.content==="string" && row.score >= 0.50)
      .slice(0,3).map(({id,content,source})=>({id,content:content.slice(0,600),source}));
  } catch { return []; }
  finally { await client.close().catch(()=>{}); }
}
