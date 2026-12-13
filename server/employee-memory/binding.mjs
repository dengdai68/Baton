// Only the host chooses the workspace, employee and invocation provenance.
import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function employeeMemoryBinding(files, agentId, input) {
  if (!files?.employeeMemoryDirectory) return null;
  const developmentPython = process.env.BATON_MEMORY_PYTHON;
  const asarRoot = fileURLToPath(new URL("../../", import.meta.url));
  const packagedRoot = asarRoot.endsWith("/app.asar/") ? join(asarRoot,"..","employee-memory") : null;
  const bundled = packagedRoot && join(packagedRoot, "python", "bin", "python3.12");
  const command = bundled || developmentPython;
  if (!command || !isAbsolute(command)) return null;
  try { await access(command, constants.X_OK); } catch { return null; }
  const root = await files.employeeMemoryDirectory(agentId);
  return {
    command,
    args: ["-I", "-B", bundled ? join(packagedRoot, "worker.py") : fileURLToPath(new URL("./worker.py", import.meta.url))],
    env: {
      MCP_AGENT_ID: agentId, MCP_MEMORY_BASE_DIR: root, MCP_MEMORY_SQLITE_PATH: join(root, "memory.db"),
      MCP_MEMORY_STORAGE_BACKEND: "sqlite_vec", MCP_CONSOLIDATION_ENABLED: "false", MCP_MDNS_ENABLED: "false",
      MCP_MEMORY_ONNX_ALLOW_DOWNLOAD: "0", MCP_MEMORY_ALLOW_HASH_EMBEDDINGS: "0", MCP_MEMORY_USE_ONNX: "1",
      BATON_MEMORY_CONTEXT: input.taskId || input.runId,
      ...(packagedRoot || process.env.BATON_MEMORY_MODEL_HOME ? {BATON_MEMORY_MODEL_HOME:packagedRoot || process.env.BATON_MEMORY_MODEL_HOME} : {}),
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
