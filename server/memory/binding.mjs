// Only the host chooses the workspace, employee and invocation provenance.
import { fork } from "node:child_process";
import { lstat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

// The signed-in directory may inspect every scope for one employee. Keep this
// IPC entry point separate from the provider's four context-bound MCP tools.
export async function manageEmployeeMemory(files, agentId, action, input) {
  const spec = await employeeMemoryBinding(files, agentId, {});
  if (action !== 'list' && !/^[a-f0-9]{64}$/.test(input.id)) {
    return {status:400, body:{error:'记忆编号无效'}};
  }
  const {page=1, pageSize=20} = input;
  const unavailable = {status:503, body:{error:'无法访问员工记忆，请稍后重试。'}};
  const db = await lstat(spec.env.MCP_MEMORY_SQLITE_PATH).catch(error => error.code === 'ENOENT' ? null : false);
  if (db === null) return action === 'list'
    ? {status:200, body:{items:[],total:0,page,pageSize,totalPages:1,hasMore:false}}
    : {status:409, body:{error:'这条记忆已更新、删除或过期，请刷新。'}};
  if (!db || !db.isFile()) return unavailable;
  return new Promise(resolve => {
    const child = fork(fileURLToPath(new URL('./management.mjs', import.meta.url)), [], {
      execPath:spec.command, execArgv:[], env:{...process.env,...spec.env},
      stdio:['ignore','ignore','ignore','ipc'], timeout:30000
    });
    child.once('message', resolve);
    child.once('error', () => resolve(unavailable));
    child.once('exit', () => resolve(unavailable));
    child.send({action, input});
  });
}
