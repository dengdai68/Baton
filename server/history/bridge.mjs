import { employeeMemoryBinding, recallForInvocation } from "../memory/binding.mjs";
import { isDeepStrictEqual } from "node:util";
import { coordinateTool, validateAction } from "./coordinate.mjs";
import http from "node:http";
import { mkdtemp, chmod, writeFile, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { runtimeStorageReferences } from "../storage-layout.mjs";
import { finishPrompts, prepareSessionInput } from "../prompts.mjs";

const adapter = fileURLToPath(new URL("./mcp.mjs",import.meta.url));
const socketPathBudget = 96;

function bridgeDirectoryPrefix() {
  const temporary = tmpdir();
  // macOS Unix sockets have a small pathname limit. The packaged app's
  // userData path is user-controlled and can exceed it, so invocation-only
  // bridge files must not live below that persistent configuration root.
  if (Buffer.byteLength(join(temporary, "baton-history-XXXXXX", "s")) <= socketPathBudget) return join(temporary, "baton-history-");
  return "/tmp/baton-history-";
}
const consoleFieldCharacters = 4000;
const consolePageCharacters = 24000;
// Bodies come from the same redacted, integrity-checked Run Files content the
// console shows; each field and page is bounded. A missing or corrupt file is
// reported on its row instead of failing the review.
async function consoleBodies(store, page, files) {
  if (!files) throw new Error("当前入口未配置控制台读取");
  const items = [];
  let characters = 0, hasMore = page.hasMore, nextCursor = page.nextCursor;
  for (const [index, { next, hasContent, ...item }] of page.items.entries()) {
    if (hasContent) {
      try {
        const reference = page.scope.kind === "task" ? store.getConsoleContentReference(page.scope.runId, item.eventId) : store.getCommunicationContentReference(page.scope.conversationId, item.eventId);
        const fields = (await files.readConsoleContent(reference))?.fields || {};
        item.content = Object.fromEntries(["text", "thinking", "input", "output"].filter(key => typeof fields[key]?.text === "string").map(key => [key, {
          text: fields[key].text.slice(0, consoleFieldCharacters), truncated: Boolean(fields[key].truncated) || fields[key].text.length > consoleFieldCharacters }]));
      } catch { item.contentUnavailable = true; }
    }
    const size = JSON.stringify(item).length;
    if (items.length && characters + size > consolePageCharacters) { hasMore = true; nextCursor = page.items[index - 1].next; break; }
    items.push(item); characters += size;
  }
  return { ...page, items, hasMore, nextCursor };
}

export async function queryHistory(store, agentId, tool, args, files) {
  const result = store.historyQuery(agentId,tool,args);
  if (tool === "read_console") return consoleBodies(store, result, files);
  if (tool !== "read_artifact") return result;
  if (!files) throw new Error("当前入口未配置交付文件读取");
  const artifact = store.historyArtifact(agentId,args.artifactId);
  let data;
  try { data = await files.readArtifactBytes(artifact.storagePath,{expected:artifact}); } catch { throw new Error("交付文件不存在、不可读取、校验失败或超过读取上限"); }
  const bytes = Buffer.isBuffer(data) ? data : data.content;
  if (!Buffer.isBuffer(bytes) || bytes.includes(0)) throw new Error("二进制产物请在工作目录或交付快照中预览");
  let content;
  try { content = new TextDecoder("utf-8",{fatal:true}).decode(bytes); } catch { throw new Error("二进制或非 UTF-8 产物请在交付快照中查看"); }
  const offset = args.offset || 0, length = args.length || 8000;
  return {...result,content:content.slice(offset,offset+length),offset,totalCharacters:content.length,hasPrevious:offset>0,complete:offset===0&&length>=content.length,hasMore:offset+length<content.length,nextOffset:offset+length<content.length ? offset+length : null};
}

// Lifetime is exactly one provider invocation. No public listener, cookies or selectable identity.
export async function withHistoryTools(store, agent, input, invoke, files) {
  // Resolve frozen physical references before the reserved-name preflight, not
  // only later in the Provider adapter. Leave the stored snapshot untouched.
  input = { ...input, runtime: runtimeStorageReferences(input.runtime) };
  const agentId = agent.sourceAgentId || agent.id;
  const identity = {runId:input.runId,taskId:input.taskId,traceId:input.traceId,agentId:agent.id,dispatchId:input.dispatchId};
  const clarificationScope = Boolean(input.dispatchId && input.taskId && input.runId && input.traceId && store.canAskUser(identity));
  const taskScope = Boolean(input.taskId && input.runId && input.traceId);
  const resumeScope = Boolean(taskScope && input.dispatchId && store.canResumeExecution(identity));
  const scope = [];

  if (taskScope && input.dispatchId) {
    const delivery = store.getDispatch(input.dispatchId);
    if (delivery && ((!delivery.interactionOnly && delivery.purpose !== "inquiry") || resumeScope)) {
      scope.push("task");
      if (delivery?.purpose === "manager" || (resumeScope && agent.id === store.getRun(input.runId).manager.id)) scope.push("manager");
      if (store.getRunTask(input.runId).kind === "automation") scope.push("automation");
    }
  }
  const coordinate = scope.length ? coordinateTool(scope, {serverValidation:true}) : null;
  let pending, asked = false, closed = false;
  // Tool discovery precedes resume_execution. Store checks live permissions on each write.
  const leader = (resumeScope && scope.includes("manager")) ||
    (taskScope && store.canUpdateWorkflowNodes(input.runId, input.taskId, agent.id, input.traceId));
  const acceptance = taskScope && input.dispatchId && store.getRun(input.runId).status === 'awaiting_acceptance';
  for (const path of input.runtime?.mcpConfigPaths || []) {
    const config = JSON.parse(await readFile(path,"utf8"));
    for (const name of ['baton_platform','baton_team','baton_conversation','baton_task','baton_memory']) {
      if (config.mcpServers?.[name]) throw new Error(name+" 是平台保留 MCP 名称");
    }
  }
  const directory = await mkdtemp(bridgeDirectoryPrefix()), socket = join(directory,"s"), configPath = join(directory,"mcp.json");
  await chmod(directory,0o700);
  const server = http.createServer(async (request,response) => {
    response.setHeader("Content-Type","application/json");
    let interaction = false;
    try {
      if (request.method !== "POST" || request.url !== "/query") throw new Error("无效历史请求");
      let body = "";
      for await (const chunk of request) { body += chunk; if (Buffer.byteLength(body)>65536) throw new Error("历史请求过大"); }
      const {tool,args,...extra} = JSON.parse(body);
      interaction = tool === 'ask_user';
      if (Object.keys(extra).length) throw new Error("请求不接受身份参数");
      if (closed) throw Error("当前入口已关闭");
      if (tool === "coordinate") {
        if (!coordinate || asked) throw Error("当前入口不能协调");
        try {
          validateAction(coordinate,args);
          if (pending && !isDeepStrictEqual(pending,args)) throw Error("本轮已登记其他协调动作");
          store.validateCoordination(identity,args);
          pending = args;
          response.end(JSON.stringify({result:{status:"registered",action:args.action}}));
        } catch (error) {
          response.statusCode = 400;
          response.end(JSON.stringify({error:error.message}));
        }
        return;
      }
      if (interaction) {
        if (pending) throw Error("本轮执行已登记协调动作");
        if (!clarificationScope) throw new Error('只有普通任务有效执行可以向用户提问');
        const result = store.askUser(identity,args);
        asked = true;
        input.onClarification?.(result);
        response.end(JSON.stringify({result}));
        return;
      }
      const params = args === undefined ? {} : args;
      if (tool === 'resume_execution') {
        if (!resumeScope) throw new Error('当前入口不能恢复执行');
        response.end(JSON.stringify({ result:store.resumeExecution(identity, params) }));
        return;
      }
      const result = leader && tool === 'update_workflow_nodes'
        ? store.updateWorkflowNodes(input.runId, input.taskId, agent.id, input.traceId, params)
        : ['list_employees','read_console'].includes(tool)
          ? await queryHistory(store,agentId,tool,params,files)
          : ['read_task','read_collaboration','read_conversation'].includes(tool)
            ? store.employeeHistoryDetail(agentId,tool,params,{taskId:input.taskId,runId:taskScope ? input.runId : undefined,conversationId:input.conversationId})
            : store.employeeHistoryList(agentId,tool,params);
      response.end(JSON.stringify({result}));
    } catch (error) { response.statusCode=400; response.end(JSON.stringify({error: (interaction && /^(?:input|questions\[|本轮执行|只有普通|请求不接受)/.test(error.message)) || /^历史|^缺少历史|^交付文件|^二进制|^当前入口/.test(error.message) ? error.message : interaction ? "无法保存用户澄清" : "历史查询失败"})); }
  });
  server.requestTimeout=10000;
  try {
    await new Promise((resolve,reject) => { server.once("error",reject); server.listen(socket,resolve); });
    await chmod(socket,0o600);
    const electronNode = process.env.BATON_ELECTRON_NODE;
    const memoryMcp = await employeeMemoryBinding(files, agentId, input);
    const service = (...args) => ({command:electronNode || process.execPath,args,alwaysLoad:true,
      env:{BATON_HISTORY_SOCKET:socket,...(electronNode ? {ELECTRON_RUN_AS_NODE:'1'}:{})}});
    const mcpServers = {
      baton_platform:service(adapter,'baton_platform'),
      baton_conversation:service(adapter,'baton_conversation',...(input.conversationId ? ['--current'] : [])),
      baton_task:service(adapter,'baton_task',...(taskScope ? ['--current'] : []),...(leader ? ['--leader'] : []),...(resumeScope ? ['--resume-execution'] : []))
    };
    if (clarificationScope || coordinate) {
      mcpServers.baton_team = service(fileURLToPath(new URL('./interaction-mcp.mjs',import.meta.url)),
        ...(clarificationScope ? ['--ask-user'] : []),...(coordinate ? ['--coordinate',...scope] : []));
    }
    if (memoryMcp) mcpServers.baton_memory = {...memoryMcp,alwaysLoad:true};
    await writeFile(configPath,JSON.stringify({mcpServers}),{mode:0o600});
    const memories = await recallForInvocation(memoryMcp, input.memoryQuery);
    const {prepared,memory} = finishPrompts(input,{
      leader, resume:resumeScope, manager:scope.includes('manager'), coordinate:Boolean(coordinate), acceptance,
      automation:scope.includes('automation'), askUser:clarificationScope, task:taskScope, memoryEnabled:Boolean(memoryMcp),
    },memories);
    prepared.historyMcp = {configPath,servers:mcpServers};
    const recordPrompt = value => input.onPrompt?.(memory
      ? { ...value, prompt: value.prompt.replaceAll(memory, '[已引用员工长期记忆]') }
      : value);
    const portable = PORTABLE_RUNTIME_IDS.includes(input.runtime?.provider);
    const invocation = portable ? { ...prepared, onPrompt: value => recordPrompt(prepareSessionInput(value)) } : prepareSessionInput(prepared);
    if (!portable) await recordPrompt(invocation);
    const result = await invoke(invocation);
    closed = true;
    // Never accept a decision supplied by the provider's final result object.
    return input.dispatchId ? { ...result, registeredAction:pending } : result;
  } finally {
    closed = true;
    server.closeAllConnections();
    if (server.listening) await new Promise(resolve => server.close(resolve));
    await rm(directory,{recursive:true,force:true});
  }
}
import {PORTABLE_RUNTIME_IDS} from '../../client/runtime-providers.mjs';
