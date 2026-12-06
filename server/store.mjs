import {usageReport} from './usage.mjs';
import {openingUsage} from './runtime/usage.mjs';
import { nextProviderRetry, pendingProviderRetry, providerRetriesExhausted, providerRetryMessage } from './provider-retry.mjs';
import {RUNTIME_IDS,RUNTIME_EFFORT_LEVELS,runtimeLabel,runtimeDisplayName,nativeSessionId} from "../client/runtime-providers.mjs";
import { workflowConnections } from "../client/workflow-description.mjs";
import { runtimeTraceMetadata } from '../client/baton-trace.mjs';
import { TASK_ATTENTION_STATUSES } from "../client/console-projections.mjs";
import { createStateJournal, copyState } from "./state-journal.mjs";
import { automationCommands } from "./automations.mjs";
import { statSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { isAbsolute, resolve, dirname } from "node:path";
import { createSqlitePersistence } from "./persistence.mjs";
import { communicationCommands, runtimeConnectionKey, sessionHandover } from "./communication-store.mjs";
import { historyCommands } from "./history/index.mjs";
import { timelineQuery, timelineRows } from "./run-timeline.mjs";
import { executionLogs } from "./execution-logs.mjs";

const now = () => new Date().toISOString(); let sequence = 0;
const id = (prefix) => `${prefix}_${Date.now().toString(36)}_${(++sequence).toString(36)}`;
const clone = copyState;
// Key-order independent comparison: stored Runtimes can be re-normalized
// without any configuration change.
const canonicalJson = value => JSON.stringify(value, (key, item) => item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
function consoleAuditProjection(event) {
  const legacyAudit = ["runtime.event", "trace.failed"].includes(event?.type) && event.data?.auditVersion !== 2;
  if (!legacyAudit) {
    const result = clone(event);
    if (result.type === 'runtime.event') {
      const metadata = runtimeTraceMetadata(result, 'event');
      if (metadata) result.data.batonTrace = metadata;
    }
    return result;
  }
  const traceId = typeof event.data?.traceId === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(event.data.traceId) ? event.data.traceId : null;
  return {
    id: event.id,
    type: event.type,
    runId: event.runId,
    timestamp: event.timestamp,
    actor: clone(event.actor),
    message: event.type === "runtime.event" ? "历史运行记录已按当前审计边界隐藏原始内容。" : "历史 Trace 失败原因已按当前审计边界隐藏原始内容。",
    data: { auditVersion: 1, ...(traceId ? { traceId } : {}) }
  };
}
const taskTransitions = { backlog: ["planning", "cancelled"], planning: ["running", "paused", "blocked", "cancelled"], running: ["review", "awaiting_human", "paused", "blocked", "cancelled"], awaiting_human: ["running", "review", "paused", "blocked", "cancelled"], review: ["awaiting_acceptance", "running", "paused", "blocked", "cancelled"], paused: ["running", "awaiting_human", "review", "cancelled"], blocked: ["running", "cancelled"], awaiting_acceptance: ["done", "running", "cancelled"], done: [], cancelled: [] };
const runTransitions = { planning: ["running", "paused", "failed", "cancelled"], running: ["review", "awaiting_human", "paused", "failed", "cancelled"], awaiting_human: ["running", "review", "paused", "failed", "cancelled"], review: ["awaiting_acceptance", "running", "paused", "failed", "cancelled"], paused: ["running", "awaiting_human", "review", "cancelled"], awaiting_acceptance: ["completed", "running", "cancelled"], completed: [], failed: ["running", "cancelled"], cancelled: [] };
const text = (value, name) => { if (typeof value !== "string" || !value.trim()) throw new Error(`${name}不能为空`); return value.trim(); };
const roleName = (value) => { const name = text(value, "角色名称"); if (name.length > 80) throw new Error("角色名称最多 80 字符"); return name; };
const defaultAcceptanceCriteria = [];
function taskAcceptanceCriteria(value) {
  if (value === undefined || (Array.isArray(value) && !value.length)) return [...defaultAcceptanceCriteria];
  if (!Array.isArray(value) || value.some((criterion) => typeof criterion !== "string")) throw new Error("任务验收标准必须是字符串数组");
  if (value.length > 20) throw new Error("任务验收标准最多 20 条");
  return value.map((criterion, index) => {
    const normalized = criterion.trim();
    if (!normalized) throw new Error(`第 ${index + 1} 条任务验收标准不能为空`);
    if (normalized.length > 500) throw new Error(`第 ${index + 1} 条任务验收标准不能超过 500 字符`);
    return normalized;
  });
}
function migrateAcceptanceCriteria(value) {
  const legacy = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const criteria = legacy.filter((criterion) => typeof criterion === "string" && criterion.trim()).map((criterion) => criterion.trim() === "交付反思" ? "项目经理交付复核" : criterion.trim());
  return criteria.length ? criteria : [...defaultAcceptanceCriteria];
}
function pluginSources(value = []) {
  if (!Array.isArray(value) || value.length > 20) throw new Error("插件来源最多 20 个");
  return value.map((source) => {
    if (!source || !/^[0-9a-f-]{36}$/.test(source.catalogId) || typeof source.enabled !== "boolean" || !Array.isArray(source.enabledPlugins) || source.enabledPlugins.length > 300 || source.enabledPlugins.some((name) => typeof name !== "string" || !name.trim())) throw new Error("插件来源绑定无效");
    return { catalogId: source.catalogId, enabled: source.enabled, enabledPlugins: [...new Set(source.enabledPlugins)] };
  });
}
function extensionBinding(value) {
  if (value.extensionSelection === undefined) return {};
  const selection = value.extensionSelection, manifest = value.extensionManifest;
  // Current plugin-level references. Existing immutable Skill snapshots below
  // stay readable; HTTP/CLI never accept that retired write protocol.
  if(selection && !Object.hasOwn(selection,'skillIds')) {
    if(Object.keys(selection).some(key=>!['pluginIds','mcpIds'].includes(key)) || !Array.isArray(selection.pluginIds) || !Array.isArray(selection.mcpIds) || !Array.isArray(manifest)) throw new Error('插件/MCP 绑定无效');
    const ids=[...selection.pluginIds,...selection.mcpIds];
    if(new Set(ids).size!==ids.length || manifest.length!==ids.length || ids.some(id=>typeof id!=='string' || !/^[0-9a-f-]{36}$/.test(id))) throw new Error('插件/MCP 版本无效');
    if(manifest.some(ref=>!['plugin','mcp'].includes(ref.kind) || !selection[ref.kind==='plugin'?'pluginIds':'mcpIds'].includes(ref.id) || typeof ref.name!=='string' || !isAbsolute(ref.path || '') || !/^[a-f0-9]{64}$/.test(ref.sha256 || '') || (ref.kind==='plugin' && (!/^[a-f0-9]{64}$/.test(ref.treeSha256 || '') || !Array.isArray(ref.skills) || ref.skills.some(path=>typeof path!=='string' || isAbsolute(path) || path.split('/').includes('..'))))) || new Set(manifest.map(ref=>ref.id)).size!==ids.length) throw new Error('插件/MCP 引用无效');
    const plugins=manifest.filter(ref=>ref.kind==='plugin');
    for(const ref of manifest) {
      if(ref.adapterVersion!==undefined && ![1,2,3].includes(ref.adapterVersion)) throw new Error('插件执行计划版本无效');
      if([2,3].includes(ref.adapterVersion) && (ref.kind!=='plugin' || ref.planTarget!==(value.provider || 'claude-code') || !['claude-code','codex'].includes(ref.sourceDialect) || !/^[a-f0-9]{64}$/.test(ref.planSha256 || ''))) throw new Error('插件冻结执行计划无效');
      if((ref.sourceRoot!==undefined || ref.sourceSha256!==undefined) && (ref.kind!=='plugin' || !isAbsolute(ref.sourceRoot || '') || !/^[a-f0-9]{64}$/.test(ref.sourceSha256 || ''))) throw new Error('插件原始源引用无效');
      if(ref.mcpAdapterVersion!==undefined && (ref.kind!=='mcp' || ref.mcpAdapterVersion!==2)) throw new Error('MCP 执行适配版本无效');
    }
    if(value.pluginSources?.length || JSON.stringify(value.skillPaths || [])!==JSON.stringify(plugins.flatMap(ref=>ref.skills.map(path=>resolve(dirname(dirname(ref.path)),path)))) || JSON.stringify(value.pluginPaths || [])!==JSON.stringify((value.provider || 'claude-code')==='claude-code'?plugins.map(ref=>dirname(dirname(ref.path))):[]) || JSON.stringify(value.mcpConfigPaths || [])!==JSON.stringify(manifest.filter(ref=>ref.kind==='mcp').map(ref=>ref.path))) throw new Error('市场模式只能使用所选插件/MCP');
    return {extensionSelection:clone(selection),extensionManifest:clone(manifest)};
  }
  if (!selection || !Array.isArray(selection.skillIds) || !Array.isArray(selection.mcpIds) || !Array.isArray(manifest)) throw new Error("市场扩展绑定无效");
  const ids = [...selection.skillIds, ...selection.mcpIds];
  if (ids.length > 60 || new Set(ids).size !== ids.length || manifest.length !== ids.length || ids.some(id => typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id))) throw new Error("市场扩展版本无效");
  if (manifest.some(ref => !ids.includes(ref.id) || !['skill', 'mcp'].includes(ref.kind) || !selection[ref.kind === 'skill' ? 'skillIds' : 'mcpIds'].includes(ref.id) || typeof ref.name !== 'string' || !isAbsolute(ref.path || '') || !/^[a-f0-9]{64}$/.test(ref.sha256 || '')) || new Set(manifest.map(ref => ref.id)).size !== ids.length) throw new Error("市场扩展引用无效");
  if (value.pluginPaths?.length || value.pluginSources?.length || ['skill', 'mcp'].some(kind => JSON.stringify(value[kind === 'skill' ? 'skillPaths' : 'mcpConfigPaths'] || []) !== JSON.stringify(manifest.filter(ref => ref.kind === kind).map(ref => ref.path)))) throw new Error("市场模式只能使用所选扩展");
  if (manifest.some(ref => ref.treeSha256 !== undefined && (ref.kind !== 'skill' || !/^[a-f0-9]{64}$/.test(ref.treeSha256)))) throw new Error("技能目录摘要无效");
  if(selection.pluginIds !== undefined && (!Array.isArray(selection.pluginIds) || selection.pluginIds.length > 30 || new Set(selection.pluginIds).size !== selection.pluginIds.length || selection.pluginIds.some(id=>typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)))) throw new Error('插件版本选择无效');
  if(manifest.some(ref=>(ref.resourceRoot !== undefined || ref.resourceSha256 !== undefined) && (ref.kind !== 'mcp' || !isAbsolute(ref.resourceRoot || '') || !/^[a-f0-9]{64}$/.test(ref.resourceSha256 || '')))) throw new Error('插件资源摘要无效');
  return { extensionSelection: { skillIds: [...selection.skillIds], mcpIds: [...selection.mcpIds], ...(selection.pluginIds === undefined ? {} : {pluginIds:[...selection.pluginIds]}) }, extensionManifest: manifest.map(({id,kind,name,path,sha256,treeSha256,resourceRoot,resourceSha256}) => ({id,kind,name,path,sha256,...(treeSha256 ? {treeSha256} : {}),...(resourceRoot ? {resourceRoot,resourceSha256} : {})})) };
}
const runtime = (value = {}) => { const provider = value.provider || "claude-code"; if (!RUNTIME_IDS.includes(provider)) throw new Error("请选择已支持的 Runtime"); return { ...(value.profileId ? { profileId: String(value.profileId) } : {}), ...extensionBinding(value), pluginSources: pluginSources(value.pluginSources), provider, executable: value.executable?.trim() || null, model: value.model?.trim() || "", effort: effortLevel(provider, value.effort), profile: value.profile?.trim() || "", skillPaths: Array.isArray(value.skillPaths) ? value.skillPaths.map((path) => resolve(path)) : [], pluginPaths: Array.isArray(value.pluginPaths) ? value.pluginPaths.map((path) => resolve(path)) : [], mcpConfigPaths: Array.isArray(value.mcpConfigPaths) ? value.mcpConfigPaths.map((path) => resolve(path)) : [] } };
function documentPaths(value = []) {
  if(!Array.isArray(value))throw new Error('节点交付位置必须是相对路径数组');
  return [...new Set(value.map(item=>{
    const path=text(item,'节点交付位置'),parts=path.replace(/\/$/,'').split('/');
    if(isAbsolute(path) || /[\\\0]/.test(path) || parts.some(part=>!part || ['.','..','.git','.baton','.baton-workspace.json'].includes(part)))throw new Error('交付位置必须是工作目录内的规范相对路径，不得包含内部目录');
    return path;
  }))];
}
function validateWorkflowInput(input) {
  if (Array.isArray(input.nodes) && input.nodes.some(node => ['ownerRole', 'repositoryPath', 'reuseOwnerFrom'].some(key => Object.hasOwn(node || {}, key)))) throw new Error('工作流节点仅使用staffingGuidance描述人员需求；不接受ownerRole、repositoryPath或reuseOwnerFrom');
  if (Object.keys(input).some(key => !['name','description','nodes','edges'].includes(key))) throw new Error('工作流包含未知字段');
  if (Array.isArray(input.nodes) && input.nodes.some(node => node && Object.keys(node).some(key => !['id','type','title','description','staffingGuidance','dependsOn','handoffFrom','deliverable','artifactPaths','position'].includes(key)))) throw new Error('工作流节点包含未知字段');
}
function workflow(input = {}, { templateId, system, current = false, enforceBranches = false } = {}) {
  if (!Array.isArray(input.nodes) || !input.nodes.length || input.nodes.length > 100) throw new Error("工作流需要 1 至 100 个节点");
  const optionalText = (value, label, maximum = 20000) => {
    if (value === undefined) return '';
    if (typeof value !== 'string' || value.length > maximum) throw new Error(`${label}必须为不超过 ${maximum} 字符的文本`);
    return value.trim();
  };
  const nodes = input.nodes.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('工作流节点必须是对象');
    const nodeId = text(raw.id === undefined ? `node_${index + 1}` : raw.id, '节点 ID');
    if (raw.id !== undefined && !/^[a-z][a-z0-9_]*$/.test(raw.id)) throw new Error('节点 ID 只能使用小写字母、数字和下划线');
    if (raw.type !== undefined && !['process','condition'].includes(raw.type)) throw new Error('节点类型必须是 process 或 condition');
    const position = raw.position;
    if (position !== undefined && (!position || typeof position !== 'object' || Array.isArray(position) || Object.keys(position).some(k => !['x','y'].includes(k)) || !['x','y'].every(k => Number.isFinite(position[k]) && Math.abs(position[k]) <= 100000))) throw new Error('节点坐标需要 -100000 至 100000 的 x、y');
    for (const field of ['dependsOn','handoffFrom']) if (raw[field] !== undefined && (!Array.isArray(raw[field]) || raw[field].some(id => typeof id !== 'string'))) throw new Error('节点依赖和交接来源必须是 ID 数组');
    return { id: nodeId, ...(current || raw.type !== undefined ? {type: raw.type ?? 'process'} : {}), title: text(raw.title, `第 ${index + 1} 个节点标题`), ...(current || raw.description !== undefined ? {description: optionalText(raw.description, '节点说明')} : {}),
      staffingGuidance: optionalText(raw.staffingGuidance === undefined ? (raw.ownerRole ? `适合由熟悉${raw.ownerRole}相关工作的成员承担；请结合成员提示词和能力判断。` : '') : raw.staffingGuidance, '人员需求'),
      dependsOn: [...new Set(raw.dependsOn || [])], handoffFrom: [...new Set(raw.handoffFrom || [])],
      deliverable: optionalText(raw.deliverable, '交付定义') || (raw.type === 'condition' ? `依据实际证据判断「${raw.title}」，说明理由并交回经理选择分支。` : `完成「${raw.title}」并交付可验收文件。`), artifactPaths: documentPaths(raw.artifactPaths, nodeId),
      ...(position === undefined ? {} : { position: { x: position.x, y: position.y } }),
      ...(!current ? { repositoryPath: raw.repositoryPath || null } : {}), ...(!current && raw.reuseOwnerFrom ? { reuseOwnerFrom: raw.reuseOwnerFrom } : {}) };
  });
  const ids = new Set(nodes.map(node => node.id));
  if (ids.size !== nodes.length) throw new Error('工作流节点 ID 不能重复');
  for (const node of nodes) {
    if (!/^[a-z][a-z0-9_]*$/.test(node.id)) throw new Error('节点 ID 只能使用小写字母、数字和下划线');
    for (const ref of [...node.dependsOn, ...node.handoffFrom]) if (!ids.has(ref) || ref === node.id) throw new Error(`节点「${node.title}」引用了不存在或自身的依赖节点`);
  }
  if (input.edges !== undefined && !Array.isArray(input.edges)) throw new Error('工作流连线必须是数组');
  const connections = workflowConnections({ nodes, ...(input.edges === undefined ? {} : { edges: input.edges }) });
  if (connections.length > 300) throw new Error('工作流最多 300 条连线');
  const edgeIds = new Set(), pairs = new Set();
  const edges = connections.map((raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !['id','source','target','sourcePort','targetPort','condition','description','dependency','handoff'].includes(key))) throw new Error('连线字段无效');
    const id = text(raw.id === undefined ? `link_${index + 1}` : raw.id, '连线 ID'), pair = JSON.stringify([raw.source, raw.target]);
    if (raw.id !== undefined && !/^[a-z][a-z0-9_]*$/.test(raw.id)) throw new Error('连线 ID 无效');
    if (!/^[a-z][a-z0-9_]*$/.test(id) || edgeIds.has(id)) throw new Error('连线 ID 无效或重复');
    if (!ids.has(raw.source) || !ids.has(raw.target) || raw.source === raw.target) throw new Error('连线必须连接两个不同的现有节点');
    if (pairs.has(pair)) throw new Error('两个节点之间不能重复创建同向连线');
    for (const field of ['dependency','handoff']) if (raw[field] !== undefined && typeof raw[field] !== 'boolean') throw new Error('连线关系标识必须为布尔值');
    const dependency = raw.dependency ?? false, handoff = raw.handoff ?? true;
    if (!dependency && !handoff) throw new Error('连线至少需要一种交接或前置依赖关系');
    for(const key of ['sourcePort','targetPort'])if(raw[key]!==undefined&&!['top','right','bottom','left'].includes(raw[key]))throw new Error('连接点必须是 top/right/bottom/left');
    edgeIds.add(id); pairs.add(pair);
    return { id, source: raw.source, target: raw.target, ...Object.fromEntries(['sourcePort','targetPort'].filter(key=>raw[key]!==undefined).map(key=>[key,raw[key]])), ...(current || raw.condition !== undefined ? {condition: optionalText(raw.condition, '分支条件', 2000)} : {}), description: optionalText(raw.description, '连线说明'), dependency, handoff };
  });
  if(enforceBranches)assertWorkflowBranches({nodes,edges});
  for (const [index, node] of nodes.entries()) for (const [field, flag] of [['dependsOn','dependency'],['handoffFrom','handoff']]) {
    const derived = edges.filter(edge => edge.target === node.id && edge[flag]).map(edge => edge.source);
    if (input.edges !== undefined && input.nodes[index][field] !== undefined && JSON.stringify([...node[field]].sort()) !== JSON.stringify([...derived].sort())) throw new Error('节点关系与连线定义不一致，请按连线同步依赖和交接来源');
    node[field] = derived;
  }
  const visiting = new Set(), visited = new Set();
  const visit = nodeId => {
    if (visiting.has(nodeId)) throw new Error('工作流节点依赖不能形成循环；返工请使用普通交接连线');
    if (visited.has(nodeId)) return;
    visiting.add(nodeId); nodes.find(node => node.id === nodeId).dependsOn.forEach(visit); visiting.delete(nodeId); visited.add(nodeId);
  };
  nodes.forEach(node => visit(node.id));
  return { id: templateId || id('workflow'), system: Boolean(system), name: text(input.name, '工作流名称'), description: optionalText(input.description, '工作流说明'), nodes, ...(current || input.edges !== undefined ? {edges} : {}) };
}
function assertWorkflowBranches(definition) {
  const degree=new Map();for(const edge of workflowConnections(definition))degree.set(edge.source,(degree.get(edge.source)||0)+1);
  const node=definition.nodes.find(node=>node.type!=='condition'&&degree.get(node.id)>1);
  if(node)throw new Error(`流程节点「${node.title}」最多一条出口连线；多个出口请改为条件节点。`);
}
const exampleWorkflow = {
  id: "content_delivery", name: "内容交付", description: "从可信材料整理简报、创作内容，再独立审校。",
  nodes: [
    { id: "content_brief", title: "内容简报与验收标准", staffingGuidance: "选择能梳理受众、事实边界与验收标准的成员。", dependsOn: [], deliverable: "交付内容简报，列出输入事实、未知事项与验收标准。", artifactPaths: ["docs/content-brief/"] },
    { id: "content_creation", title: "内容创作与编辑", staffingGuidance: "选择能依据简报撰写准确清晰内容的成员。", dependsOn: ["content_brief"], deliverable: "依据内容简报交付可直接审阅的内容稿。", artifactPaths: ["docs/content/"] },
    { id: "content_review", title: "内容审校与质量核查", staffingGuidance: "选择非作者、能独立核对事实和验收标准的成员。", dependsOn: ["content_creation"], deliverable: "交付独立审校记录，明确问题、证据和返工建议。", artifactPaths: ["docs/content-review/"] }
  ]
};
function migrateWorkflowTemplates(value) {
  return (value || []).map((item) => workflow(item, { templateId: item.id, system: item.system, current: true }));
}
function agent(id, name, description, color, provider, kind = "business") { return { id, name, initials: name.slice(0, 2).toUpperCase(), color, description, kind, systemPrompt: `${description} 评估交接并完成可核验交付，信息不足时向合适成员咨询。`, capabilities: [], runtime: runtime({ provider, extensionSelection: {pluginIds:[],mcpIds:[]}, extensionManifest: [] }), allowedTools: [], status: "active", system: false, createdAt: now() }; }
const managerId = "system_project_manager";
const humanMember = { id: "human_operator", type: "human", name: "本机用户", role: "需求方/最终业务决策人", capabilities: ["业务取舍", "外部事实", "最终决策"] };
const agents = [agent(managerId, "项目经理", "依据成员交接推进工作流，决定何时提交人类验收；业务判断由对应节点负责。", "violet", "claude-code", "manager"), agent("agent_analyst", "内容编辑", "擅长整理可信资料、区分事实与推断并撰写清晰内容。", "cyan", "claude-code"), agent("agent_tester", "独立审校", "独立核对原始材料、事实边界、验收标准和交付文件，明确报告问题。", "green", "claude-code")];
function legacyStatus(step) { return step?.status === "completed" ? "completed" : step?.status === "failed" ? "failed" : step?.status === "awaiting_answer" ? "waiting_human" : ["cancelled", "invalidated", "superseded"].includes(step?.status) ? "skipped" : ["executing", "ready", "awaiting_review", "retrying"].includes(step?.status) ? "running" : "queued"; }
function migrate(loaded) {
  if (!loaded) return null;
  const state = clone(loaded), claudeRuntime = (value = {}) => runtime(value);
  for (const key of ["agents", "teams", "tasks", "runs", "events", "artifacts", "messages", "decisions", "traces", "roles"]) state[key] ||= [];
  state.workflowTemplates = migrateWorkflowTemplates(state.workflowTemplates);
  state.agents = state.agents.filter((item) => item.id !== "system_reflection_agent");
  for (const item of state.agents) { item.runtime = claudeRuntime(item.runtime); item.system = Boolean(item.system); delete item.role; }
  for (const item of state.tasks) {
    item.workspacePath ||= process.cwd(); item.workflowSnapshot ||= clone(state.workflowTemplates.find((template) => template.id === item.workflowTemplateId));
    item.workflowSnapshot = workflow(item.workflowSnapshot, { templateId: item.workflowSnapshot.id, system: item.workflowSnapshot.system });
    item.managerRuntime = claudeRuntime(item.managerRuntime); delete item.reflectionRuntime; delete item.reflectionAgentId;
    if (item.archivedAt === undefined) item.archivedAt = item.archived ? item.updatedAt || now() : null;
    delete item.archived;
    item.acceptanceCriteria = migrateAcceptanceCriteria(item.acceptanceCriteria);
  }
  for (const current of state.runs) {
    for (const step of current.steps || []) {
      const traceId = `legacy_trace_${current.id}_${step.id}`;
      if (!state.traces.some((item) => item.id === traceId)) state.traces.push({ id: traceId, runId: current.id, workflowNodeId: step.nodeId, agentId: step.ownerAgentId, status: step.status === "completed" ? "completed" : step.status === "failed" ? "failed" : "legacy", startedAt: step.startedAt || null, endedAt: step.completedAt || null, tracePath: `runs/${current.id}/steps/${step.id}/`, inputArtifactIds: [], outputArtifactIds: [], error: step.error || null, legacy: true });
    }
    current.waitingConversationId ||= null; current.waitingNodeId ||= null; current.waitingAgentId ||= null; current.pendingMessageIds ||= [];
    current.deliveryReview ||= current.reflection || null;
    // `currentFocus` is a project-manager decision, not a derived node lifecycle.
    // Keep legacy completed runs neutral: a completed Run has no "current" work.
    current.currentFocus ||= null;
    for (const key of ["steps", "workItems", "traceId", "agentContexts", "artifactIds", "loopControls", "reflectionCycles", "nodeStates", "reflectionAgent", "reflection"]) delete current[key];
  }
  for (const item of state.traces) if (item.agentId === "system_reflection_agent") item.agentId = state.runs.find((run) => run.id === item.runId)?.manager?.id || managerId;
  for (const item of state.events) if (item.actor?.id === "system_reflection_agent" || item.actor?.name === "交付反思师") { const manager = state.runs.find((run) => run.id === item.runId)?.manager; item.actor = { type: "agent", id: manager?.id || managerId, name: manager?.name || "项目经理" }; item.message = item.message?.replace(/交付反思师/g, "项目经理").replace(/独立交付反思/g, "项目经理交付复核").replace(/交付反思/g, "项目经理交付复核"); }
  for (const item of state.artifacts) { item.traceId ||= item.stepId ? `legacy_trace_${item.runId}_${item.stepId}` : null; item.category ||= item.name?.startsWith("repos/") ? "code" : "document"; delete item.stepId; delete item.producedByWorkItemId; delete item.producedByRevision; }
  for (const item of state.messages) { item.conversationId ||= item.consultationThreadId || `conversation_${item.runId}_${item.relatedStepId || "general"}`; delete item.relatedStepId; delete item.consultationThreadId; }
  for (const item of state.decisions) { delete item.threadId; delete item.sourceStepId; item.status ||= "confirmed"; }
  // Retired collections remain opaque stored history; current APIs never project them.
  delete state.consultationThreads;
  return state;
}

// Current employee configuration has no repository binding. Historical Task/Run
// snapshots retain their own repository metadata and startup semantics.
const baseEmployeeConfiguration = agent => {if(!agent)return agent;const {repository,...employee}=agent;return clone(employee);};

// Effort vocabularies come from the real CLIs (claude --help effort levels;
// codex debug models supported_reasoning_levels, codex-cli 0.160.0). Codex does
// not locally reject unknown effort values, so the platform must reject values
// outside the known vocabulary instead of inventing per-model tables here.
const EFFORT_LEVELS = RUNTIME_EFFORT_LEVELS;
function effortLevel(provider, value) {
  const item = value ?? "";
  if (typeof item !== "string" || item.length > 64 || /[\0\r\n]/.test(item)) throw new Error("Runtime 配置必须为单行文本");
  const trimmed = item.trim();
  if (trimmed && !(provider==='opencode' ? /^[a-zA-Z0-9_.-]{1,64}$/.test(trimmed) : EFFORT_LEVELS[provider].includes(trimmed))) throw new Error(`思考等级必须是 ${EFFORT_LEVELS[provider].join(" / ")} 之一或留空`);
  return trimmed;
}
function runtimeConnection(value = {}) {
  const provider = value.provider || "claude-code";
  if (!RUNTIME_IDS.includes(provider)) throw new Error("请选择已支持的 Runtime");
  const result = { provider };
  for (const key of ["model", "executable", "profile"]) {
    const item = value[key] ?? "";
    if (typeof item !== "string" || item.length > 4096 || /[\0\r\n]/.test(item)) throw new Error("Runtime 配置必须为单行文本");
    result[key] = item.trim() || (key === "executable" ? null : "");
  }
  result.effort = effortLevel(provider, value.effort);
  if(result.effort && !result.model && ["cursor","gemini","opencode"].includes(provider))throw new Error("请先选择模型，再指定思考等级");
  return result;
}

export function clearWorkspaceHistory(databasePath, configurationDirectory) {
  const persistence = createSqlitePersistence(databasePath, {configurationDirectory});
  try {
    persistence.clearExecutionCollections([
      'tasks', 'runs', 'traces', 'artifacts', 'messages', 'decisions', 'dispatches', 'runAttachments',
      'automationTriggers', 'communicationConversations', 'communicationDeliveries',
      'communicationMessages', 'communicationEvents', 'communicationAttachments', 'consultationThreads'
    ]);
  } finally { persistence.close(); }
}

export function createStore({ databasePath = process.env.BATON_DB_PATH || ":memory:", workspaceRoot = null, workspaceRootAuthoritative=false,
  onSaveDiagnostic, onLoadDiagnostic, onAttentionWaitStart, configurationDirectory, configurationPublish, runtimeInstalled = () => true } = {}) {
  if (workspaceRoot !== null && (!isAbsolute(workspaceRoot) || resolve(workspaceRoot) === "/")) throw new Error("系统工作根目录必须是非根绝对目录");
  const persistence = createSqlitePersistence(databasePath, { onSaveDiagnostic, onLoadDiagnostic, configurationDirectory, configurationPublish }), loaded = persistence.load({lazy:true}); const initialState = (loaded?.settings?.installationId ? loaded : migrate(loaded)) || { agents: clone(agents), teams: [], tasks: [], workflowTemplates: [workflow(exampleWorkflow, { templateId: exampleWorkflow.id, current: true })], runs: [], traces: [], artifacts: [], messages: [], decisions: [], roles: [], events: [{ id: "evt_welcome", type: "workspace.ready", runId: null, timestamp: now(), actor: { type: "system", name: "Baton" }, message: "工作区已就绪。", data: {} }] };
  if(!loaded){const values=persistence.configurationValues();initialState.settings={...values.settings,...initialState.settings};for(const key of ['extensionCatalog','extensionRemovals'])if(values[key])initialState[key]=values[key];}
  const journal = createStateJournal(initialState), state = journal.state;
  state.roles ||= [];
  const employeeConfiguration = item => !item ? item : {...baseEmployeeConfiguration(item),inheritedExtensionSelection:Object.fromEntries(['pluginIds','mcpIds'].map(key=>[key,[...new Set((item.roleIds || []).flatMap(id=>state.roles.find(role=>role.id===id)?.extensionSelection?.[key] || []))]]))};
  // Current configuration uses ordered roleIds. Immutable historical snapshots
  // retain their own singular/plural shape and are never resolved against live roles.
  if(state.agents.some(employee=>employee.roleId)){
    persistence.close();throw new Error('旧员工 roleId 配置已废弃；请在旧版本解除角色绑定后升级，或显式重新初始化配置。不会自动迁移或清除数据。');
  }
  const roleSnapshotsOf = (roleIds = []) => roleIds.map(roleId=>{
    const role=state.roles.find(item=>item.id===roleId);
    if(!role)throw new Error('绑定的角色不存在，请先在角色管理中创建');
    return {id:role.id,name:role.name,prompt:role.prompt};
  });
  const runtimeWithManifest = (previous, manifest) => {
    const plugins=manifest.filter(ref=>ref.kind==='plugin');
    return {...runtime({...previous,extensionSelection:{pluginIds:plugins.map(ref=>ref.id),mcpIds:manifest.filter(ref=>ref.kind==='mcp').map(ref=>ref.id)},extensionManifest:manifest,
      skillPaths:plugins.flatMap(ref=>ref.skills.map(path=>resolve(dirname(dirname(ref.path)),path))),pluginPaths:previous.provider==='claude-code'?plugins.map(ref=>dirname(dirname(ref.path))):[],mcpConfigPaths:manifest.filter(ref=>ref.kind==='mcp').map(ref=>ref.path),pluginSources:[]}),profileId:previous.profileId};
  };
  const effectiveRuntime = employee => {
    const previous=employee.runtime, refs=new Map((previous.extensionManifest || []).map(ref=>[ref.id,ref]));
    for(const roleId of employee.roleIds || []) {
      const role=state.roles.find(item=>item.id===roleId);
      if(!role)throw new Error('绑定的角色不存在');
      if(!role.extensionSelection?.pluginIds.length && !role.extensionSelection?.mcpIds.length)continue;
      const binding=role.extensionBindings?.[previous.provider];
      if(!binding)throw new Error(`角色「${role.name}」的插件/MCP 不兼容 ${previous.provider}`);
      for(const ref of binding.extensionManifest)refs.set(ref.id,ref);
    }
    return refs.size===(previous.extensionManifest || []).length ? clone(previous) : runtimeWithManifest(previous,[...refs.values()]);
  };
  const withRoleSnapshot = snapshot => !snapshot || snapshot.roleSnapshots !== undefined || snapshot.roleSnapshot !== undefined ? snapshot : {...snapshot,runtime:effectiveRuntime(snapshot),roleSnapshots:roleSnapshotsOf(snapshot.roleIds)};
  const roleView = ({extensionBindings,...role}) => clone({...role,extensionSelection:role.extensionSelection || {pluginIds:[],mcpIds:[]}});
  const validateRoleExtensions = input => {
    const selection=input.extensionSelection || {pluginIds:[],mcpIds:[]};
    if(!selection || Object.keys(selection).some(key=>!['pluginIds','mcpIds'].includes(key)) || ['pluginIds','mcpIds'].some(key=>!Array.isArray(selection[key]) || new Set(selection[key]).size!==selection[key].length))throw new Error('角色插件/MCP 选择无效');
    for(const [kind,key] of [['plugin','pluginIds'],['mcp','mcpIds']])for(const id of selection[key])if(!state.extensionCatalog.some(item=>item.kind===kind && item.id===id && !item.deletedAt))throw new Error('角色所选扩展未安装或已删除');
    const bindings=input.extensionBindings || {};
    if((selection.pluginIds.length || selection.mcpIds.length) && !Object.keys(bindings).length)throw new Error('角色扩展没有兼容的 Runtime');
    for(const [provider,binding] of Object.entries(bindings)) {
      extensionBinding({...binding,provider});
      if(JSON.stringify(binding.extensionSelection)!==JSON.stringify(selection))throw new Error('角色扩展引用与选择不一致');
    }
    return {extensionSelection:clone(selection),extensionBindings:clone(bindings)};
  };
  const assertRoleBindings = roleIds => {
    if(roleIds===undefined)return [];
    if(!Array.isArray(roleIds) || roleIds.some(value=>typeof value!=='string') || new Set(roleIds).size!==roleIds.length)throw new Error('roleIds 必须是不重复的角色 ID 数组，清空请使用 []');
    roleSnapshotsOf(roleIds);return [...roleIds];
  };
  state.runAttachments ||= [];
  state.dispatches ||= [];
  state.extensionRemovals ||= [];
  state.extensionCatalog ||= [];
  state.settings ||= {};
  state.settings.installationId ||= randomUUID();
  // Provider slots are permanent; IDs remain stable for employee references.
  state.settings.runtimeProfiles ||= [];
  const profiles = () => state.settings.runtimeProfiles;
  const ensureProfile = (connection) => {
    let item = profiles().find(item => item.provider === connection.provider);
    if (!item) { item = { id: `runtime_${connection.provider}`, provider: connection.provider, model: "", effort: "", enabled: true }; profiles().push(item); }
    return item;
  };
  for (const provider of RUNTIME_IDS) {
    if (profiles().filter(item => item.provider === provider).length > 1) throw new Error(`Runtime ${provider} 存在多项旧配置，请先合并为每种 Provider 一项；不会自动迁移或重置数据`);
    ensureProfile({ provider });
  }
  const assertRuntimeEnabled = (value) => {
    if (!runtimeInstalled(value?.provider)) throw new Error("Runtime 未安装或当前客户端找不到可执行文件，无法启用或执行");
    const item = profiles().find(item => item.provider === value?.provider);
    if (!item || item.enabled === false) throw new Error(`${({codex:"Codex", "claude-code":"Claude Code", dsh:"DeepSeek Harness"})[value?.provider] || value?.provider} Runtime 已停用，请在设置中启用后重试`);
  };
  const resolveAgentRuntime = (value = {}) => {
    if (!value.profileId) return runtime(value);
    const profile = profiles().find(item => item.id === value.profileId);
    if (!profile) throw new Error("Runtime 配置不存在，请重新选择");
    // The shared profile owns provider/model/effort; the employee keeps its own
    // executable, which a profile reload must not drop.
    const connection = runtimeConnection({ provider: profile.provider, model: profile.model, effort: profile.effort });
    return { ...runtime({ ...value, ...connection, executable: value.executable ?? null }), profileId: profile.id };
  };
  const bindRuntime = (value = {}) => {
    const resolved = resolveAgentRuntime(value);
    for (const entry of state.extensionRemovals) {
      const selected = resolved.extensionSelection?.[entry.kind === "plugin" ? "pluginIds" : "mcpIds"] || [];
      if (selected.includes(entry.id)) throw new Error(`「${entry.name}」已删除，请重新选择已安装的插件或 MCP`);
    }
    return { ...resolved, profileId: resolved.profileId || ensureProfile(runtimeConnection(resolved)).id };
  };
  for (const employee of state.agents.filter(item => item.status !== "deleted")) employee.runtime = bindRuntime(employee.runtime);
  for (const employee of state.agents) { employee.kind ||= employee.system ? "manager" : "business"; employee.systemPrompt ??= employee.description || ""; employee.roleIds ??= []; delete employee.roleId; delete employee.role; }
  for (const current of loaded?.settings?.installationId ? [] : state.runs.filter(item => !item.manager || !item.participants || item.failure === undefined)) {
    const task = journal.get("tasks", current.taskId), team = journal.get("teams", task?.teamId);
    current.manager ||= clone(journal.get("agents", managerId));
    current.participants ||= [...(team?.memberAgentIds || [...new Set(Object.values(task?.nodeAssignments || {}))]).map((memberId) => journal.get("agents", memberId)).filter(Boolean).map((item) => ({ ...withRoleSnapshot(clone(item)), type: "agent" })), { ...clone(current.manager), type: "agent", kind: "manager" }, ...(task?.kind === "automation" ? [] : [clone(humanMember)])];
    current.failure ??= null;
  }
  persistence.save(state, loaded?.settings?.installationId ? journal : null); journal.commit();
  if(!loaded?.settings?.installationId)Object.assign(initialState,persistence.load({lazy:true}));
  let transactionDepth = 0;
  const pendingEvents = [], pendingNotifications = [];
  // Remember the exact transition even if a pause and resume occur between two reminder checks.
  const waitStarts = new Map();
  // Delivery observers run after the outer transaction commits.
  function deliverWaitStart(wait) {
    try { onAttentionWaitStart?.(wait); } catch { /* Notification state cannot change a committed Run. */ }
  }
  function beginWait(runId,status,since) {
    const wait = {runId,status,since:Date.parse(since)};
    if (transactionDepth) waitStarts.set(runId,wait);
    else deliverWaitStart(wait);
  }
  const notificationListeners = new Set();
  const deliverNotification = notice => { for (const listener of notificationListeners) { try { listener(clone(notice)); } catch { /* Presentation cannot roll back business state. */ } } };
  const notify = notice => { if(transactionDepth)pendingNotifications.push(notice);else deliverNotification(notice); };
  const listeners = new Set(), save = () => { if (!transactionDepth) { persistence.save(state, journal); journal.commit(); } }, getAgent = (value) => journal.get("agents", value), getTeam = (value) => journal.get("teams", value), getTask = (value) => journal.get("tasks", value), getRun = (value) => journal.get("runs", value), getTrace = (value) => journal.get("traces", value), getRole = (value) => journal.get("roles", value);
  const taskRuns = taskId => journal.select('runs','taskId',taskId).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||(journal.entry('runs',b.id).position-journal.entry('runs',a.id).position));
  const runAgent = (current, agentId) => current?.participants?.find((item) => item.type === "agent" && item.id === agentId && !(current.removedParticipantIds || []).includes(item.id)) || (current?.manager?.id === agentId ? current.manager : null);
  // Identity, duties and role text stay frozen for a Run. From the next turn the
  // Runtime follows the employee once its selected connection differs from the one
  // frozen into the task; an unchanged employee keeps the frozen (or task-level)
  // Runtime. The comparison uses the user-selected connection identity
  // (provider/model/profile/effort and extension selection), not the executable
  // path: the executable is resolved from the shared profile at load time and is
  // not part of what the user picked. Deleted employees and an invalid live
  // configuration keep the frozen value.
  const connectionIdentity = value => canonicalJson({ provider: value?.provider || "claude-code", model: value?.model || "", profile: value?.profile || "", effort: value?.effort || "", extensionSelection: value?.extensionSelection || null });
  const followedRuntime = (employeeId, frozenRuntime, runRuntime = frozenRuntime) => {
    const employee = getAgent(employeeId);
    if (!employee || employee.status === "deleted") return runRuntime;
    let live;
    try { live = effectiveRuntime(employee); } catch { return runRuntime; }
    return connectionIdentity(live) === connectionIdentity(frozenRuntime) ? runRuntime : live;
  };
  const currentRunAgent = (current, agentId) => {
    const member = runAgent(current, agentId);
    if (!member) return member;
    const frozen = member.id === current.manager?.id ? getTask(current.taskId)?.managerSnapshot?.runtime : member.runtime;
    const runtime = followedRuntime(member.sourceAgentId || member.id, frozen || member.runtime, member.runtime);
    return runtime === member.runtime ? member : { ...member, runtime };
  };
  const addEvent = ({ type, runId = null, actor = { type: "system", name: "Baton" }, message, data = {} }, recordId = id("evt")) => { const item = { id: recordId, type, runId, timestamp: now(), actor: clone(actor), message: text(message, "事件说明"), data: clone(data) }; state.events.push(item); save();
    if (type === 'run.completed' && data.completion !== 'automatic') {
      const task=getTask(getRun(runId)?.taskId);
      if(task)notify({id:item.id,type,runId,taskId:task.id,title:task.title});
    }
    if (transactionDepth) pendingEvents.push(item); else listeners.forEach((listener) => listener(clone(item))); return item; };
  const definition = (current, nodeId) => getTask(current.taskId)?.workflowSnapshot?.nodes.find((item) => item.id === nodeId); const assertNode = (current, nodeId) => { if (!definition(current, nodeId)) throw new Error("工作流节点不存在"); };
  // Include public scheduling metadata only while the delivery is waiting.
  function dispatchView(item) {
    const autoRetry = pendingProviderRetry(item);
    return autoRetry ? { ...item, autoRetry } : item;
  }
  // A task can have several recipients waiting. Surface the earliest due retry.
  function runAutoRetry(run, after = -Infinity) {
    if (!run || !["planning", "running", "review"].includes(run.status)) return null;
    return journal.select("dispatches", "runId", run.id).map(pendingProviderRetry)
      .filter(retry => retry && Date.parse(retry.nextRetryAt) > after).sort((a, b) => a.nextRetryAt.localeCompare(b.nextRetryAt))[0] || null;
  }
  function collaborationWorkspace(current, selected) {
    const runId = current.id;
    const included = new Map(selected.map(id => [id, journal.get('messages', id)]));
    for(const item of [...included.values()]) {
      if(item.replyToMessageId){const question=journal.get('messages',item.replyToMessageId);if(question?.runId===runId)included.set(question.id,question);}
    }
    for (const id of persistence.collaborationAnswers(runId,selected)) included.set(id,journal.get('messages',id));
    const context=persistence.collaborationContext(runId,[...included.keys()],[...included.values()].map(item=>item.traceId).filter(Boolean));
    const dispatches=context.dispatchIds.map(id=>journal.get('dispatches',id)),events=context.eventIds.map(id=>journal.get('events',id));
    const traces=new Map([...included.values()].filter(item=>item.traceId).map(item=>[item.traceId,getTrace(item.traceId)]));
    for(const delivery of dispatches)for(const id of delivery.traceIds||[]){const trace=getTrace(id);if(trace)traces.set(id,trace);}
    return {
      run: { id:runId, participants:current.participants, manager:current.manager, task:{kind:getTask(current.taskId).kind,workflowSnapshot:getTask(current.taskId).workflowSnapshot} },
      messages:[...included.values()], dispatches:dispatches.map(dispatchView), traces:[...traces.values()].filter(Boolean), events,
      acceptanceFiles:Object.fromEntries(events.filter(e=>e.type==='run.awaiting_acceptance').map(e=>[e.id,persistence.acceptanceFiles(runId,e.timestamp)])), artifacts:[],
    };
  }
  function assignments(currentMembers, template, input = {}) { const result = {}; for (const item of template.nodes) { const agentId = input[item.id] || (item.reuseOwnerFrom && result[item.reuseOwnerFrom]); if (!agentId || !currentMembers.memberAgentIds.includes(agentId) || getAgent(agentId)?.status !== "active") throw new Error(`节点「${item.title}」必须显式分配给一位可用任务成员`); result[item.id] = agentId; } const repositories = new Map(); for (const item of template.nodes.filter((node) => node.repositoryPath)) { const owner = result[item.id]; if (repositories.has(owner) && repositories.get(owner) !== item.repositoryPath) throw new Error("一个成员只能处理一个 Git 仓库"); repositories.set(owner, item.repositoryPath); } return result; }
  const currentEmployee = value => { const employee = getAgent(value); return employee?.status === "deleted" ? null : employee; };
  // The former separate team manager is a member in the current read model.
  // Saving a team writes only the current member set; Task/Run snapshots stay intact.
  const teamMembers = team => [...new Set([...(team.memberAgentIds || []), team.managerAgentId].filter(Boolean))].filter(currentEmployee);
  function memberIds(input, { active = false, empty = false } = {}) {
    if (!Array.isArray(input) || input.some(value => typeof value !== "string") || new Set(input).size !== input.length) throw new Error("memberAgentIds 必须是不重复的数字员工 ID 数组");
    if ((!empty && !input.length) || input.some(value => !currentEmployee(value) || active && currentEmployee(value).status !== "active")) throw new Error(active ? "请选择可用的任务成员，已删除或停用员工不能加入" : "请选择存在的数字员工");
    return [...input];
  }
  function validateTeam(input) {
    if (Object.hasOwn(input, "managerAgentId")) throw new Error("团队不再指定经理，请使用 memberAgentIds；在任务中显式选择 managerAgentId");
    return { memberAgentIds: memberIds(input.memberAgentIds, { empty: true }) };
  }
  const taskReadModel = task => { const { teamId, team, priority, ...record } = task; return clone({ ...record, memberAgentIds: task.memberAgentIds || [...(task.memberSnapshots || []).map(member => member.id), task.managerSnapshot?.id || task.managerAgentId].filter(Boolean) }); };
  function recoverableFailedTraces(runId) {
    const current = getRun(runId);
    return journal.select("traces", "runId", runId).filter(trace => {
      if (trace.runId !== runId || trace.status !== "failed" || trace.type === "inquiry") return false;
      const delivery = journal.select("dispatches", "runId", runId).find(item => item.traceIds.includes(trace.id));
      if (current.failure?.dispatchId && delivery?.id !== current.failure.dispatchId) return false;
      return !delivery || (!delivery.interactionOnly && !delivery.escalatedAt && ["cancelled", "queued"].includes(delivery.status) && delivery.traceIds.at(-1) === trace.id);
    });
  }
  function failedBusinessTraces(runId) {
    return recoverableFailedTraces(runId).filter(trace => ["node", "instruction", "consultation"].includes(trace.type));
  }
  function taskDeletionBlock(taskId) {
    const relatedRuns = journal.select("runs", "taskId", taskId);
    if (relatedRuns.some((run) => ["planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused"].includes(run.status) || journal.select("traces", "runId", run.id).some(trace => trace.status === "running"))) return "active_run";
    const runIds = new Set(relatedRuns.map((run) => run.id));
    return [...runIds].some(runId => journal.select("dispatches", "runId", runId).some(item => item.interactionOnly && !["done", "cancelled"].includes(item.status))) ? "active_inquiries" : null;
  }
  function taskDeletionError(blockedBy) {
    return blockedBy === "active_inquiries"
      ? "存在未结束答疑，不能删除 Task；请先停止答疑或等待答复完成"
      : "存在活跃或暂停的 Run，不能删除 Task";
  }
  function resumeFailedRun(current, task, nodeId, dedupeKey, event, enqueue) {
    if (journal.select("traces", "runId", current.id).some(trace => trace.status === "running") || journal.select("dispatches", "runId", current.id).some(item => item.status === "claimed")) throw new Error("仍有活跃执行，不能重新启动失败 Run");
    const failedTrace = recoverableFailedTraces(current.id).filter(trace => trace.workflowNodeId === nodeId).at(-1);
    const original = failedTrace && journal.select("dispatches", "runId", current.id).find(item => item.traceIds.includes(failedTrace.id));
    current.completedAt = null; current.failure = null; current.status = "running";
    current.waitingConversationId = null; current.waitingNodeId = null; current.waitingAgentId = null;
    task.status = "running"; task.updatedAt = now();
    // Resume the exact delivery so inbox references, consultation parents and the
    // member's native session survive. Other pending work remains in the queue.
    let dispatch = original;
    if (dispatch) {
      dispatch.status = "queued"; dispatch.nextRetryAt = null; dispatch.updatedAt = now();
      dispatch.routingCorrectionCount = 0;
    } else if (failedTrace) {
      dispatch = enqueue(current.id, { recipientAgentId: failedTrace.agentId, workflowNodeId: nodeId, purpose: failedTrace.type, messageIds: current.pendingMessageIds || [], dedupeKey });
    } else {
      dispatch = journal.select("dispatches", "runId", current.id).find(item => item.status === "queued" && !item.interactionOnly)
        || enqueue(current.id, { recipientAgentId: current.manager.id, workflowNodeId: nodeId, purpose: "manager", messageIds: current.pendingMessageIds || [], dedupeKey });
    }
    dispatch.autoRetryCount = 0;
    dispatch.nextRetryAt = null;
    dispatch.continueRequested = true;
    current.pendingRetryDispatchId = dispatch.id;
    current.retryingDispatchId = dispatch.id;
    addEvent({ ...event, runId: current.id, actor: humanMember, data: { ...event.data, dispatchId: dispatch.id, recipientAgentId: dispatch.recipientAgentId, cancelledDispatchIds: [] } });
    return clone(current);
  }
  let communicationNotificationCache, catalogCache;
  return {
    ...communicationCommands(state, save, withRoleSnapshot, journal, persistence, notify),
    ...automationCommands(state, journal, persistence),
    ...historyCommands(state, { databasePath, employeeConfiguration, journal, persistence }),
    configurationBlocked(){return persistence.configurationBlocked();},
    close() { this.closeHistory(); listeners.clear(); notificationListeners.clear(); pendingNotifications.length=0; persistence.close(); },
    // Both handles belong to this instance. The idle HTTP lease spans the two VACUUMs.
    compactStorageDatabases() {
      if (transactionDepth) throw Error('数据库事务尚未结束，请稍后清理');
      const databases = [{id:'database',...persistence.compactDatabase()},{id:'history',...this.compactHistoryDatabase()}];
      const net = databases.reduce((sum,item) => sum + item.beforeBytes - item.bytes,0);
      return {target:'database',freedBytes:Math.max(0,net),details:{databases}};
    },
    // Check persisted active work even if no provider process is currently registered.
    storageCleanupBlock() {
      if (journal.select('dispatches','status','claimed',{idsOnly:true}).length) return '任务投递正在执行，请稍后清理';
      if (['claimed','running'].some(status => journal.select('communicationDeliveries','status',status,{idsOnly:true}).length)) return '沟通成员正在回复，请稍后清理';
      for (const status of ['planning','running','review']) {
        if (journal.select('runs','status',status).some(run => getTask(run.taskId)?.kind === 'automation')) return '自动化正在执行，请稍后清理';
      }
      return null;
    },
    // Commit logical removal before touching files so interrupted cleanup is retryable.
    markStorageContentPurged(ids) {
      const at = now();
      return this.transaction(() => {
        for (const id of ids) {
          const row = journal.get('artifacts',id);
          if (row && !row.contentPurgedAt) { row.contentPurgedAt = at; row.contentPurgeReason = 'hidden-artifacts'; }
        }
      });
    },
    prepareDataReset() {
      if (state.runs.some(run => ["planning", "running", "review"].includes(run.status)) || state.traces.some(trace => trace.status === "running") || state.dispatches.some(delivery => delivery.status === "claimed") || state.communicationDeliveries.some(delivery => ["claimed", "running"].includes(delivery.status))) throw new Error("请先停止正在执行的任务和沟通，再清除数据");
      return state.runs.filter(run => getTask(run.taskId)?.workspaceManaged).map(run => ({ taskId: run.taskId, runId: run.id, path: resolve(run.workspacePath) }));
    },
    // Read only live candidate runs; notification progress lives outside the business database.
    async *attentionWaits() {
      let scanned = 0;
      for (const status of ['awaiting_human', 'awaiting_acceptance', 'failed']) {
        for (const runId of journal.select('runs', 'status', status, {idsOnly:true})) {
          if (++scanned % 32 === 0) await new Promise(resolve=>setImmediate(resolve));
          const run = getRun(runId);
          if (run?.status !== status) continue;
          const task = getTask(run.taskId);
          if (!task || task.archivedAt || ![status, ...(status === 'failed' ? ['blocked'] : [])].includes(task.status)) continue;
          let since = run.acceptanceRequest?.requestedAt || task.updatedAt;
          if (status === 'failed') since = run.completedAt || task.updatedAt;
          if (status === 'awaiting_human') {
            const question = journal.select('dispatches','runId',runId).filter(d=>d.status === 'waiting')
              .map(d=>journal.get('messages',d.waitingMessageId)).find(m=>m?.recipient.type === 'human');
            if (!question) continue;
            since = question.createdAt > task.updatedAt ? question.createdAt : task.updatedAt;
          }
          if (status === 'awaiting_acceptance' && task.automationId && this.canCompleteRun(run.id)) {
            const automation = journal.get('automations', task.automationId);
            if (automation?.enabled && automation.nextTriggerAt) continue;
            if (automation?.updatedAt > since) since = automation.updatedAt;
          }
          yield {runId, taskId:task.id, title:task.title, status, since:Date.parse(since)};
        }
      }
    },
    // A stable installation identifier scopes navigation independently of the access path.
    getInstallationId() { return state.settings.installationId; },
    getNavigationNotifications() {
      const communicationVersion = ['communicationConversations', 'communicationMessages', 'communicationDeliveries', 'agents']
        .map(name => journal.version(name)).join(':');
      if (communicationNotificationCache?.version !== communicationVersion) {
        communicationNotificationCache = { version: communicationVersion, unreadCount: this.communicationUnreadCount() };
      }
      return {
        taskAttentionCount: persistence.countTasksByStatus(TASK_ATTENTION_STATUSES),
        communicationUnreadCount: communicationNotificationCache.unreadCount
      };
    },
    getCatalogReferences() {
      const version=['agents','roles','teams','workflowTemplates','tasks'].map(name=>journal.version(name)).join(':');if(catalogCache?.version===version)return clone(catalogCache.value);
      const value={
        agents:state.agents.filter(item=>item.status!=='deleted').map(({id,name,kind,status,description,color,initials,roleIds})=>({id,name,kind,status,description:description?.slice(0,240),color,initials,roleIds:clone(roleIds)})),
        roles:state.roles.map(({id,name})=>({id,name})),
        teams:state.teams.map(item=>({id:item.id,name:item.name,status:item.status,memberAgentIds:teamMembers(item)})),
        workflowTemplates:state.workflowTemplates.map(({id,name})=>({id,name})),
        taskWorkflows:persistence.taskWorkflowReferences()
      };catalogCache={version,value};return clone(value);
    },
    getOverview() {
      const statuses=['awaiting_human','awaiting_acceptance','paused','blocked','failed','planning','running','review'];
      const runs=statuses.flatMap(status=>journal.select('runs','status',status).filter(run=>getTask(run.taskId)?.kind!=='automation').slice(0,1)).map(run=>this.getRunSummary(run.id).run);
      const tasks=this.queryDirectory('tasks',{page:1,pageSize:3}).items;
      const logs=this.getExecutionLogs({source:'task',limit:6}).items.reverse(),events=logs.map(row=>({id:row.id,timestamp:row.timestamp,type:row.type,message:row.message,actor:{name:row.name},data:{}}));
      return {overviewCounts:persistence.overviewCounts(),runs,tasks,events,teams:state.teams.length?[this.getDirectoryItem('teams',state.teams[0].id)]:[]};
    },
    getDirectoryItem(name,id) {
      const item=journal.get(name,id);if(!item || name==='agents' && item.status==='deleted')throw new Error('目录记录不存在');
      if(name==='agents')return employeeConfiguration(item);
      if(name==='roles')return roleView(item);
      if(name==='tasks')return {...taskReadModel(item),runs:taskRuns(id).map(({id,taskId,status})=>({id,taskId,status}))};
      if(name==='teams')return clone({...item,memberAgentIds:teamMembers(item),members:teamMembers(item).map(id=>employeeConfiguration(getAgent(id)))});
      return clone(item);
    },
    queryDirectory(name,query={}) {
      const page=persistence.queryEntities(name,query);
      page.items=page.items.map(id=>{
        if(name==='tasks') {
          const task=getTask(id), runs=taskRuns(id);
          return {
            id, title:task.title, objective:task.objective.slice(0,240), status:task.status, autoRetry:runAutoRetry(runs[0]),
            workspaceKind:task.workspaceManaged?'managed':'legacy', memberAgentIds:task.memberAgentIds, workflowTemplateId:task.workflowTemplateId, workflowSnapshot:{name:task.workflowSnapshot.name},
            pinnedAt:task.pinnedAt || null, archivedAt:task.archivedAt, createdAt:task.createdAt, updatedAt:task.updatedAt, deletionBlockedBy:taskDeletionBlock(id),
            runs:runs.map(({id,taskId,status})=>({id,taskId,status}))
          };
        }
        const item=this.getDirectoryItem(name,id);
        if(name==='workflowTemplates')item.referenceCount=journal.select('tasks','workflowTemplateId',id).length;
        return item;
      });
      return page;
    },
    getBootstrap({light=false}={}) {
      if(light)return {installationId:state.settings.installationId,...this.getNavigationNotifications()};
      const tasks = state.tasks.filter(task => task.kind !== "automation").map((task) => ({ id: task.id, title: task.title, objective: task.objective.slice(0, 240), status: task.status, workspaceKind: task.workspaceManaged ? "managed" : "legacy", memberAgentIds: task.memberAgentIds || [...(task.memberSnapshots || []).map(member => member.id), task.managerSnapshot?.id || task.managerAgentId].filter(Boolean), workflowTemplateId: task.workflowTemplateId, workflowSnapshot: { name: task.workflowSnapshot.name }, archivedAt: task.archivedAt, deletionBlockedBy: taskDeletionBlock(task.id), createdAt: task.createdAt, updatedAt: task.updatedAt }));
      const taskById = new Map(tasks.map((task) => [task.id, task]));
      const counts = new Map(state.runs.map((run) => [run.id, { traceCount: 0, ...persistence.artifactCounts(run.id) }]));
      for (const trace of state.traces) if (counts.has(trace.runId)) counts.get(trace.runId).traceCount++;
      return { installationId: state.settings.installationId, communicationUnreadCount: this.listCommunications().reduce((sum, item) => sum + item.unreadCount, 0), tasks: clone(tasks), runs: state.runs.filter(run => taskById.has(run.taskId)).map((run) => ({ id: run.id, taskId: run.taskId, status: run.status, startedAt: run.startedAt, completedAt: run.completedAt, task: clone(taskById.get(run.taskId)), ...counts.get(run.id) })), agents: this.listAgents(), roles: this.listRoles(), teams: this.listTeams(), workflowTemplates: this.listWorkflowTemplates(), events: state.events.filter(event => !event.type.startsWith("automation.") && (!event.runId || taskById.has(getRun(event.runId)?.taskId))).slice(-6).map((event) => ({ id: event.id, type: event.type, runId: event.runId, actor: clone(event.actor), timestamp: event.timestamp, message: event.message.slice(0, 240), data: {} })) };
    },
    getConsoleContentReference(runId, eventId) {
      const row = journal.get("events", eventId), event = row?.runId === runId && row.type === "runtime.event" && row.data?.auditVersion === 2 ? row : null;
      const trace = event && getTrace(event.data.traceId);
      const reference = event?.data?.contentRef;
      if (!getRun(runId) || !trace || trace.runId !== runId || trace.agentId !== event.actor?.id || !reference) throw new Error("执行内容不存在或当时未保存");
      const prefix = `runs/${runId}/traces/${trace.id}/`;
      if (!reference.storagePath?.startsWith(prefix) || !/^content-[0-9a-f-]{36}\.json$/.test(reference.storagePath.slice(prefix.length)) || !/^[0-9a-f]{64}$/.test(reference.sha256) || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("执行内容关联无效");
      return clone(reference);
    },
    getConsoleEvents(runId, { agentId, traceId = null, before = null, limit = 200 } = {}) {
      const current = getRun(runId);
      if (!current || !current.participants.some(member => member.type === "agent" && member.id === agentId)) throw new Error("Run 成员不存在");
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new Error("日志页大小必须在 1 至 500 之间");
      const trace = traceId ? getTrace(traceId) : null;
      if (traceId && (!trace || trace.runId !== runId || trace.agentId !== agentId)) throw new Error("Trace 不属于当前成员");
      const result=persistence.consolePage(runId,agentId,{traceId,before,limit});
      return {...result,events:result.events.map(consoleAuditProjection),traces:[...new Set([...result.events.map(event=>event.data?.traceId),traceId].filter(Boolean))].map(id=>getTrace(id)).filter(Boolean).map(trace=>clone(trace.runtime ? {...trace,agent:{id:trace.agentId,runtime:trace.runtime}} : trace))};

    },
    transaction(command) {
      if (transactionDepth) return command();
      journal.begin(); transactionDepth = 1;
      let result;
      try { result = command(); if (result?.then) throw new Error("Store 事务必须同步"); persistence.save(state, journal); journal.commit(); }
      catch (error) { if(error.committed)journal.commit();else journal.rollback(); pendingEvents.length = 0; pendingNotifications.length=0; waitStarts.clear(); throw error; }
      finally { transactionDepth = 0; }
      const starts = [...waitStarts.values()]; waitStarts.clear(); starts.forEach(deliverWaitStart);
      const events = pendingEvents.splice(0); events.forEach((event) => listeners.forEach((listener) => { try { listener(clone(event)); } catch { /* A subscriber cannot roll back committed state. */ } }));
      pendingNotifications.splice(0).forEach(deliverNotification);
      return result;
    },
    getWorkspaceSettings() { return workspaceRootAuthoritative?{workspaceRoot,source:'startup'}:{ workspaceRoot: state.settings?.workspaceRoot || workspaceRoot, source: state.settings?.workspaceRoot ? "saved" : "startup" }; },
    listRuntimeProfiles() { return clone(profiles().map(item => { const installed = runtimeInstalled(item.provider); return { id: item.id, provider: item.provider, installed, enabled: installed && item.enabled !== false, model: item.model || "", effort: item.effort || "", employeeCount: state.agents.filter(agent => agent.status !== "deleted" && agent.runtime.profileId === item.id).length }; })); },
    resolveAgentRuntime(value) { return clone(resolveAgentRuntime(value)); },
    assertRuntimeEnabled(value) { assertRuntimeEnabled(value); },
    saveRuntimeProfile(input, profileId) {
      if (!input || typeof input !== "object" || Array.isArray(input) || !Object.keys(input).length || Object.keys(input).some(key => !["model", "effort", "enabled"].includes(key))) throw new Error("Runtime 仅接受 model、effort、enabled 的非空部分更新；不再支持具名连接");
      const previous = profiles().find(item => item.id === profileId);
      if (!previous) throw new Error("Runtime 配置不存在；仅可更新固定的 Claude Code/Codex/DeepSeek Harness");
      if (Object.hasOwn(input, "enabled") && typeof input.enabled !== "boolean") throw new Error("Runtime enabled 必须为布尔值");
      if (Object.hasOwn(input, "enabled") && !runtimeInstalled(previous.provider)) throw new Error("Runtime 未安装或当前客户端找不到可执行文件，不能改变可用开关");
      for (const key of ["model", "effort"]) if (Object.hasOwn(input, key) && typeof input[key] !== "string") throw new Error(`Runtime ${key} 必须为单行文本`);
      const connection = runtimeConnection({ provider: previous.provider, model: input.model ?? previous.model, effort: input.effort ?? previous.effort });
      return this.transaction(() => {
        Object.assign(previous, { model: connection.model, effort: connection.effort, enabled: input.enabled ?? (previous.enabled !== false) });
        delete previous.name; delete previous.executable; delete previous.profile;
        for (const employee of state.agents.filter(agent => agent.status !== "deleted" && agent.runtime.profileId === previous.id)) employee.runtime = resolveAgentRuntime(employee.runtime);
        addEvent({ type: "settings.runtime_updated", actor: humanMember, message: "人类更新了本机 Runtime 配置", data: { profileId: previous.id, enabled: previous.enabled } });
        return this.listRuntimeProfiles().find(item => item.id === previous.id);
      });
    },
    updateWorkspaceSettings(input) {
      const path = input?.workspaceRoot;
      if (typeof path !== "string" || !isAbsolute(path) || resolve(path) === "/" || path.includes("\0") || path.length > 4096) throw new Error("系统工作根目录必须是非根绝对目录");
      return this.transaction(() => {
        state.settings = { ...state.settings, workspaceRoot: resolve(path) };
        addEvent({ type: "settings.workspace_updated", actor: humanMember, message: "人类更新了新任务的默认工作目录", data: {} });
        return this.getWorkspaceSettings();
      });
    },
    // The active dispatcher can wake on a deadline while other members are still working.
    nextProviderRetryAt(runId, after) { return runAutoRetry(getRun(runId), after)?.nextRetryAt || null; },
    listDispatches(runId) { return clone(journal.select("dispatches", "runId", runId).map(dispatchView)); },
    enqueueManagerAssignments(runId, delivery, assignments) {
      return this.transaction(() => {
        const current = getRun(runId);
        if (delivery.recipientAgentId !== current.manager.id) throw new Error("只有当前经理可以派工");
        if (!Array.isArray(assignments) || !assignments.length) throw new Error("assignments 必须是非空派工数组");
        const recipients = new Set();
        for (const assignment of assignments) {
          if (!assignment || typeof assignment !== 'object' || Array.isArray(assignment) || Object.keys(assignment).some(key => !['nextNodeId', 'nextAgentId', 'instruction'].includes(key))) throw new Error("派工项仅接受 nextNodeId、nextAgentId、instruction");
          assertNode(current, assignment.nextNodeId);
          if (!runAgent(current, assignment.nextAgentId) || assignment.nextAgentId === current.manager.id || recipients.has(assignment.nextAgentId)) throw new Error("派工接收者必须是其他成员，且同批不能重复");
          text(assignment.instruction, "派工指令"); recipients.add(assignment.nextAgentId);
        }
        if (assignments.length === 1) this.setCurrentFocus(runId, assignments[0].nextNodeId);
        return assignments.map((assignment, index) => {
          const dedupeKey = `assignment:${delivery.id}:${index}`;
          const existing = journal.select("dispatches", "runId", runId).find(item => item.dedupeKey === dedupeKey);
          if (existing) return clone(existing);
          const message = this.addMessage({ runId, workflowNodeId: assignment.nextNodeId, traceId: delivery.traceIds?.at(-1), sender: { type: 'agent', id: current.manager.id, name: current.manager.name }, recipientAgentId: assignment.nextAgentId, kind: 'handoff', content: assignment.instruction });
          return this.enqueueDispatch(runId, { recipientAgentId: assignment.nextAgentId, workflowNodeId: assignment.nextNodeId, purpose: 'node', messageIds: [message.id], sourceMessageId: message.id, dedupeKey });
        });
      });
    },
    memberResponsibility(runId, agentId) {
      const item = journal.select("dispatches", "runId", runId).findLast(item => item.recipientAgentId === agentId && ["node", "instruction"].includes(item.purpose));
      return item?.workflowNodeId || null;
    },
    // `runtime` is the Runtime this invocation actually uses. The orchestrator
    // pins the one read by getRunAgent before waiting for execution resources,
    // so the native session, the Trace and the Provider call cannot disagree.
    prepareMemberSession(dispatchId, traceId, cwd, runtime = null) {
      const delivery = this.getDispatch(dispatchId), current = getRun(delivery.runId), trace = getTrace(traceId);
      runtime ||= currentRunAgent(current, trace?.agentId)?.runtime;
      if (delivery.status !== "claimed" || trace?.dispatchId !== dispatchId || trace.status !== "running" || !isAbsolute(cwd) || !RUNTIME_IDS.includes(runtime?.provider)) throw new Error("会话必须绑定已领取的成员执行");
      current.memberSessions ||= {};
      let session = current.memberSessions[delivery.recipientAgentId];
      if (session && session.cwd !== cwd) throw new Error("同一成员会话的工作目录不能改变");
      const actor = { type: "agent", id: trace.agentId, name: runAgent(current, trace.agentId).name }, connectionKey = runtimeConnectionKey(runtime);
      // Sessions saved before connection tracking belong to the frozen Runtime.
      if (session && !session.connectionKey) { const frozen = runAgent(current, trace.agentId).runtime; Object.assign(session, { provider: frozen.provider, model: frozen.model || "", connectionKey: runtimeConnectionKey(frozen) }); }
      if (session && session.connectionKey !== connectionKey) {
        // Another Provider cannot resume this native conversation. Keep the
        // platform receipts (no replay); ask the new session to review first.
        const from = { provider: session.provider, model: session.model || "" }, to = { provider: runtime.provider, model: runtime.model || "" };
        session.handover ||= sessionHandover("runtime_changed", session, session.sessionId);
        session.sessionId = null; session.nativeConfirmed = false;
        delete session.inputContext; delete session.instructionsSha;
        addEvent({ type: "session.runtime_changed", runId: current.id, actor, message: `员工 Runtime 已从 ${runtimeDisplayName(from)} 切换为 ${runtimeDisplayName(to)}；已建立新会话，先回顾控制台历史再继续，已确认的平台消息不重放。`, data: { traceId, dispatchId, from, to, previousSessionId: session.handover.previousSessionId } });
      }
      const needsNativeConfirmation = runtime.provider !== "claude-code";
      const resume = Boolean(session?.sessionId && (!needsNativeConfirmation || session.nativeConfirmed));
      if (!session?.sessionId) {
        session = { ...session, sessionId: randomUUID(), usageBaseline: null, cwd, createdAt: now(), lastTraceId: traceId };
        current.memberSessions[delivery.recipientAgentId] = session;
      }
      Object.assign(session, { provider: runtime.provider, model: runtime.model || "", connectionKey, lastTraceId: traceId });
      trace.usage = openingUsage(runtime,session,resume);
      trace.runtime = { provider: runtime.provider, model: runtime.model || "" };
      trace.providerSessionId = needsNativeConfirmation && !session.nativeConfirmed ? null : session.sessionId; trace.sessionMode = resume ? "resume" : "new";
      addEvent({ type: resume ? "session.resumed" : "session.created", runId: current.id, actor, message: resume ? "续接该成员的既有会话。" : "为该成员建立独立会话。", data: { traceId, dispatchId, sessionId: session.sessionId } });
      save(); return { ...clone(session), resume };
    },
    bindProviderSession(traceId, providerSessionId) {
      const trace = getTrace(traceId), current = getRun(trace?.runId), session = current?.memberSessions?.[trace?.agentId];
      if (!session || session.lastTraceId !== traceId || trace.status !== "running" || session.provider === "claude-code" || !nativeSessionId(providerSessionId)) throw new Error("Provider 会话绑定无效");
      if (session.nativeConfirmed && session.sessionId !== providerSessionId) throw new Error("Provider 会话与成员绑定不一致");
      session.sessionId = providerSessionId; session.nativeConfirmed = true; trace.providerSessionId = providerSessionId;
      save();
    },
    memberInputMessages(dispatchId) {
      const delivery = this.getDispatch(dispatchId), current = getRun(delivery.runId);
      const messages = journal.select("messages", "runId", current.id);
      const received = new Set(current.memberSessions?.[delivery.recipientAgentId]?.inputMessageIds || []);
      // An older global watermark is not proof that this member read a message
      // addressed to somebody else. Per-message receipts are authoritative.
      return clone(messages.filter(item => !received.has(item.id) && ['agent','human'].includes(item.sender.type) && item.sender.id !== delivery.recipientAgentId));
    },
    confirmMemberInput(traceId, messageId, inputContext, messageIds, instructionsSha) {
      const trace = getTrace(traceId), current = getRun(trace?.runId), session = current?.memberSessions?.[trace?.agentId];
      if (!session || session.lastTraceId !== traceId) throw new Error("不能确认其他成员会话的输入");
      if (messageId && !journal.select("messages", "runId", current.id).some(item => item.id === messageId)) throw new Error("输入游标不属于 Run");
      const delivered = messageIds || this.memberInputMessages(trace.dispatchId).map(item => item.id);
      if (delivered.some(id => !journal.select("messages", "runId", current.id).some(item => item.id === id))) throw new Error('输入消息不属于 Run');
      session.inputMessageIds = [...new Set([...(session.inputMessageIds || []), ...delivered])];
      session.inputThroughMessageId = messageId;
      if (inputContext) session.inputContext = clone(inputContext);
      if (instructionsSha) session.instructionsSha = instructionsSha;
      // The handover request reached a native session that made progress.
      delete session.handover;
      save();
    },
    resetMemberSession(traceId, reason) {
      const trace = getTrace(traceId), current = getRun(trace?.runId), session = current?.memberSessions?.[trace?.agentId];
      if (!session || session.sessionId !== trace.providerSessionId || session.lastTraceId !== traceId) throw new Error("不能重建其他执行的会话");
      const previousSessionId = session.sessionId;
      session.handover ||= sessionHandover("session_lost", session, previousSessionId);
      session.sessionId = null; session.nativeConfirmed = false;
      delete session.usageBaseline;
      delete session.inputContext;
      delete session.instructionsSha;
      addEvent({ type: "session.reset", runId: current.id, actor: { type: "agent", id: trace.agentId, name: runAgent(current, trace.agentId).name }, message: "原生会话不可用，下次创建新会话并先回顾控制台历史；已确认的平台消息不重放。", data: { traceId, sessionId: previousSessionId, reason } });
      save();
    },
    listPatrolRunIds() {
      const candidates=new Map(['planning','running','review'].flatMap(status=>journal.select('runs','status',status)).map(run=>[run.id,run]));
      for(const dispatch of journal.select('dispatches','status','queued')) if(dispatch.interactionOnly){const run=getRun(dispatch.runId);if(run && ['completed','cancelled','paused'].includes(run.status))candidates.set(run.id,run);}
      return [...candidates.values()].filter(run=>!getTask(run.taskId)?.archivedAt).map(run=>run.id);
    },
    hasRun(runId) { return Boolean(getRun(runId)); },
    taskRunIds(taskId) { return journal.select('runs','taskId',taskId,{idsOnly:true}); },
    listRecoveryRunIds() {
      return [...new Set([...this.listPatrolRunIds(),...journal.select('runs','status','awaiting_human',{idsOnly:true}),...journal.select('traces','status','running').map(row=>row.runId),...journal.select('dispatches','status','claimed').map(row=>row.runId)])];
    },
    prepareRunPatrol(runId) {
      // Detection only reads metadata; clone/persist only when creating work.
      const current = getRun(runId);
      if (!current || getTask(current.taskId).archivedAt || current.status === "failed" || this.hasPendingHumanQuestion(runId)) return false;
      const deliveries = journal.select("dispatches", "runId", runId);
      if (deliveries.some(item => item.status === "claimed") || journal.select("traces", "runId", runId).some(trace => trace.status === "running")) return false;
      const active = ["planning", "running", "review"].includes(current.status);
      const queued = deliveries.filter(item => item.status === "queued" && (active || item.interactionOnly));
      if (queued.length) return queued.some(item => !item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now());
      if (!active) return false;
      return this.transaction(() => {
        const lastTrace = journal.select("traces", "runId", runId).at(-1);
        this.enqueueDispatch(runId, { recipientAgentId: current.manager.id, workflowNodeId: current.currentFocus?.nodeId || getTask(current.taskId).workflowSnapshot.nodes[0].id, purpose: "manager", dedupeKey: "patrol:" + (lastTrace?.id || "initial"), coordinationFollowup: true, patrol: true });
        addEvent({ type: "run.manager_patrol", runId, message: "运行中暂无执行者，已触发经理继续推进。", data: { trigger: "idle", intervalMs: 10000 } });
        return true;
      });
    },
    initializeDispatches(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current.taskId);
        if (journal.select("dispatches", "runId", runId, {idsOnly:true}).length > 0 || ["completed", "cancelled", "failed", "awaiting_acceptance"].includes(current.status)) return;
        const nodeId = current.waitingNodeId || task.workflowSnapshot.nodes[0].id;
        const question = journal.select("messages", "runId", runId).filter(item => item.conversationId === current.waitingConversationId && ["agent_consultation", "clarification_question"].includes(item.kind)).at(-1);
        if (question) {
          const parent = this.enqueueDispatch(runId, { recipientAgentId: question.sender.id, workflowNodeId: nodeId, purpose: question.sender.id === current.manager.id ? "manager" : "node", messageIds: [question.id], dedupeKey: "legacy-wait:" + question.id });
          const record = journal.get("dispatches", parent.id); record.status = "waiting"; record.waitingMessageId = question.id;
          if (question.recipient.type === "agent") this.enqueueDispatch(runId, { recipientAgentId: question.recipient.id, workflowNodeId: task.workflowSnapshot.nodes.find((node) => task.nodeAssignments[node.id] === question.recipient.id)?.id || nodeId, purpose: "consultation", messageIds: [question.id], parentDispatchId: parent.id, dedupeKey: "question:" + question.id });
        } else this.enqueueDispatch(runId, { recipientAgentId: current.manager.id, workflowNodeId: nodeId, purpose: "manager", messageIds: current.pendingMessageIds || [], dedupeKey: "initial-manager" });
        this.syncWaiting(runId);
      });
    },
    getDispatch(dispatchId) { const item = journal.get("dispatches", dispatchId); if (!item) throw new Error("Dispatch 不存在"); return clone(item); },
    enqueueDispatch(runId, input) {
      const current = getRun(runId);
      if (input.parentDispatchId && journal.get("dispatches", input.parentDispatchId)?.runId !== runId) throw new Error("父投递不属于当前 Run");
      const interactionOnly = input.purpose === "inquiry" || Boolean(input.parentDispatchId && journal.get("dispatches", input.parentDispatchId)?.interactionOnly);
      // A peer already in flight may finish after another peer fails. Preserve
      // its trace-backed handoff, but claimDispatch keeps this work stopped.
      const source = input.sourceMessageId && journal.get("messages", input.sourceMessageId);
      const settlingTrace = source?.traceId && getTrace(source.traceId);
      const settling = settlingTrace?.runId === runId && ['running', 'completed'].includes(settlingTrace.status);
      if (!current || getTask(current.taskId).archivedAt || (current.status === "failed" && !settling || ["completed", "cancelled"].includes(current.status) && !interactionOnly)) throw new Error("Run 不接受新投递");
      if (!runAgent(current, input.recipientAgentId)) throw new Error("投递收件人必须是 Run 数字员工");
      assertNode(current, input.workflowNodeId);
      if (!["manager", "node", "consultation", "instruction", "delivery_review", "inquiry"].includes(input.purpose)) throw new Error("投递用途无效");
      if (input.sourceMessageId != null && journal.get("messages", input.sourceMessageId)?.runId !== runId) throw new Error("投递来源消息不属于 Run");
      const existing = input.dedupeKey && journal.select("dispatches", "runId", runId).find(item => item.dedupeKey === input.dedupeKey || item.coalescedDedupeKeys?.includes(input.dedupeKey));
      if (existing) return clone(existing);
      const messageIds = [...new Set(input.messageIds || [])];
      if (messageIds.some((value) => journal.get("messages", value)?.runId !== runId)) throw new Error("投递消息不属于 Run");
      // Only untouched report notifications at the same manager FIFO tail may
      // share a future invocation. Never amend an already claimed model input.
      const isReport = item => {
        const message = journal.get('messages', item.sourceMessageId);
        return item.recipientAgentId === current.manager.id && item.purpose === 'manager' && !item.parentDispatchId && !item.interactionOnly && !item.patrol && !item.deferredRevisit &&
          message?.runId === runId && message.kind === 'handoff' && message.sender.type === 'agent' && message.sender.id !== current.manager.id && getTrace(message.traceId)?.agentId === message.sender.id;
      };
      const tail = journal.select('dispatches','runId',runId).filter(item => item.recipientAgentId === input.recipientAgentId).at(-1);
      if (messageIds.length === 1 && messageIds[0] === input.sourceMessageId && isReport(input) && tail?.status === 'queued' && tail.attempts === 0 && !tail.nextRetryAt && isReport(tail)) {
        tail.messageIds = [...new Set([...tail.messageIds, ...messageIds])];
        tail.coalescedSourceMessageIds = [...new Set([tail.sourceMessageId, ...(tail.coalescedSourceMessageIds || []), input.sourceMessageId])];
        tail.coalescedDedupeKeys = [...new Set([...(tail.coalescedDedupeKeys || []), ...(input.dedupeKey ? [input.dedupeKey] : [])])];
        tail.updatedAt = now();
        addEvent({ type:'dispatch.reports_coalesced', runId, message:'员工报告已合并到经理待处理投递。', data:{dispatchId:tail.id,messageIds} });
        save(); return clone(tail);
      }
      const item = {
        id: id("dispatch"), runId, recipientAgentId: input.recipientAgentId, workflowNodeId: input.workflowNodeId, purpose: input.purpose, interactionOnly, messageIds,
        sourceMessageId: input.sourceMessageId || null, parentDispatchId: input.parentDispatchId || null, waitingMessageId: null,
        status: "queued", attempts: 0, autoRetryCount: 0, nextRetryAt: null, traceIds: [], dedupeKey: input.dedupeKey || null,
        ...(input.patrol ? { patrol: true } : {}), ...(input.coordinationFollowup ? { coordinationFollowup: true } : {}),
        ...(input.deferredRevisit ? { deferredRevisit: true } : {}), createdAt: now(), updatedAt: now()
      };
      state.dispatches.push(item); save(); return clone(item);
    },
    hasPendingHumanQuestion(runId) { return this.pendingQuestions(runId).some((item) => item.recipient.type === "human"); },
    canExecuteDispatch(dispatchId) {
      const item = journal.get("dispatches", dispatchId), current = getRun(item?.runId);
      return Boolean(current && !getTask(current.taskId).archivedAt && item.status === "claimed" && (["running", "review", "failed", "awaiting_human"].includes(current.status) || item.interactionOnly));
    },
    cancelInquiries(runId) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      for (const item of journal.select("dispatches", "runId", runId).filter(item => item.interactionOnly && !["done", "cancelled"].includes(item.status))) { item.status = "cancelled"; item.nextRetryAt = null; item.updatedAt = now(); }
      this.syncWaiting(runId);
      addEvent({ type: "run.inquiries_cancelled", runId, actor: humanMember, message: "人类已停止本轮答疑；原任务状态不变。", data: {} }); save();
    },
    claimDispatch(runId) {
      const current = getRun(runId);
      if (!current || current.status === "failed" || getTask(current.taskId).archivedAt) return null;
      if (this.hasPendingHumanQuestion(runId)) return null;
      const deliveries = journal.select("dispatches", "runId", runId);
      const busy = new Set(deliveries.filter(item => item.status === 'claimed').map(item => item.recipientAgentId));
      const belongsToRetry = item => {
        if (!current.retryingDispatchId) return true;
        const seen = new Set();
        for (let parent = item; parent && !seen.has(parent.id); parent = journal.get("dispatches", parent.parentDispatchId)) {
          if (parent.id === current.retryingDispatchId) return true;
          seen.add(parent.id);
        }
        return false;
      };
      const pendingWork = deliveries.some(item => !item.deferredRevisit && !['done', 'cancelled'].includes(item.status));
      const deferredReady = item => !item.deferredRevisit || !pendingWork || current.retryingDispatchId === item.id;
      const ready = item => item.runId === runId && item.status === "queued" && !busy.has(item.recipientAgentId)
        && belongsToRetry(item)
        && deferredReady(item)
        && (current.pendingRetryDispatchId === item.id || !deliveries.some(earlier => earlier.recipientAgentId === item.recipientAgentId && earlier.status === 'queued' && deferredReady(earlier) && belongsToRetry(earlier) && (['planning', 'running', 'review'].includes(current.status) || earlier.interactionOnly) && deliveries.indexOf(earlier) < deliveries.indexOf(item)))
        && (["planning", "running", "review"].includes(current.status) || item.interactionOnly) && (!item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now());
      const requested = journal.get("dispatches", current.pendingRetryDispatchId);
      const item = requested && ready(requested) ? requested : journal.select("dispatches", "runId", runId).find(ready);
      if (!item) return null;
      if (current.pendingRetryDispatchId === item.id) delete current.pendingRetryDispatchId;
      item.status = "claimed"; item.nextRetryAt = null; item.attempts += 1; item.updatedAt = now(); save(); return clone(item);
    },
    attachDispatchTrace(dispatchId, traceId) {
      const item = journal.get("dispatches", dispatchId), trace = getTrace(traceId);
      if (!item || item.status !== "claimed" || trace?.runId !== item.runId || trace.agentId !== item.recipientAgentId) throw new Error("投递与 Trace 不匹配");
      item.traceIds.push(traceId); trace.dispatchId = dispatchId; save();
    },
    // Spend the original delivery's allowance and preserve the member's received input.
    retryTransientDispatch(dispatchId, error, failure, delayMs) {
      const item = journal.get("dispatches", dispatchId);
      if (item?.status !== "claimed") return;
      const retry = nextProviderRetry(item.autoRetryCount, delayMs);
      if (!retry) return this.stopFailedDispatch(dispatchId, error, failure, true);
      item.autoRetryCount = retry.attempt;
      item.continueRequested = true;
      return this.retryDispatch(dispatchId, error, delayMs, failure, retry);
    },
    retryDispatch(dispatchId, error, delayMs = 300000, failure = null, autoRetry = null) {
      const item = journal.get("dispatches", dispatchId);
      if (!item || item.status !== "claimed") return;
      item.status = "queued"; item.lastError = String(error); item.nextRetryAt = autoRetry?.nextRetryAt || new Date(Date.now() + delayMs).toISOString(); item.updatedAt = now();
      if (failure) { item.lastErrorKind = failure.kind; item.lastErrorSignature = failure.signature; item.errorStreak = failure.streak || 1; }
      else if (item.lastErrorKind === "provider") delete item.lastErrorKind;
      addEvent({
        type: "dispatch.retry_scheduled", runId: item.runId,
        message: autoRetry ? providerRetryMessage(autoRetry) : "调用未完成，投递已保留并安排重试。",
        data: { dispatchId, nextRetryAt: item.nextRetryAt, error: item.lastError, ...(autoRetry && { autoRetry }), ...(failure && { failureKind: failure.kind, errorStreak: item.errorStreak }) }
      });
      save();
      return clone(item);
    },
    rejectDispatchRouting(dispatchId, traceId, reason) {
      return this.transaction(() => {
        const item = journal.get('dispatches', dispatchId), trace = getTrace(traceId);
        if (item?.routingError?.traceId === traceId) return clone(item);
        if (!item || item.status !== 'claimed' || trace?.dispatchId !== dispatchId || trace.status !== 'running') throw new Error('协调拒收必须关联当前执行的投递与 Trace');
        const message = `协调指令未生效：${text(reason, '协调错误')}。本次没有建立派工、咨询或验收。`;
        item.routingError = { traceId, message };
        this.completeTrace(traceId, { status: 'failed', error: message });
        const correctionScheduled = (item.routingCorrectionCount || 0) < 1;
        const failure = { kind: 'routing', signature: 'routing', streak: (item.routingCorrectionCount || 0) + 1 };
        if (correctionScheduled) {
          item.autoRetryCount = 0;
          item.routingCorrectionCount = 1;
          this.retryDispatch(dispatchId, message, 0, failure);
        } else this.stopFailedDispatch(dispatchId, message, failure);
        addEvent({ type: 'run.routing_incomplete', runId: item.runId, message, data: { auditVersion: 2, traceId, dispatchId, failureKind: 'routing', correctionScheduled } });
        return clone(item);
      });
    },
    stopFailedDispatch(dispatchId, error, failure, exhausted = false) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId), current = item && getRun(item.runId);
        if (!item || item.status !== 'claimed') throw new Error('投递未领取，不能停止失败重试');
        item.status = 'cancelled'; item.nextRetryAt = null; item.updatedAt = now(); item.lastError = String(error);
        if (!exhausted && failure?.kind !== 'session') item.autoRetryCount = 0;
        item.lastErrorKind = failure?.kind; item.lastErrorSignature = failure?.signature; item.errorStreak = failure?.streak || 1;
        addEvent({
          type: 'dispatch.retry_stopped', runId: item.runId,
          message: exhausted ? providerRetriesExhausted : '自动重试已停止；请先排查原始错误，再由人类明确恢复。',
          data: { dispatchId, error: item.lastError, attempts: item.attempts, failureKind: failure?.kind, ...(exhausted && { autoRetryExhausted: true }) }
        });
        if (!item.interactionOnly && ['planning', 'running', 'review', 'awaiting_human', 'failed'].includes(current.status)) {
          delete current.retryingDispatchId;
          this.failRun(item.runId, item.lastError, 'runtime'); current.failure.dispatchId = item.id;
        }
        return clone(item);
      });
    },
    escalateFailedDispatch(dispatchId, { error, kind, signature, streak } = {}) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId), current = item && getRun(item.runId);
        if (!item || item.status !== "claimed" || !current) throw new Error("投递未领取，不能升级");
        if (!["node", "instruction"].includes(item.purpose)) throw new Error("只有业务投递可以升级经理处置");
        const kindLabel = kind === "workspace_artifact" ? "工作区/Artifact 校验" : "协议/结果校验";
        item.status = "cancelled"; item.nextRetryAt = null;
        item.lastError = String(error); item.lastErrorKind = kind; item.lastErrorSignature = signature; item.errorStreak = streak || 1;
        item.escalatedAt = now(); item.updatedAt = now();
        const note = this.addMessage({ runId: item.runId, workflowNodeId: item.workflowNodeId, sender: { type: "system", id: "baton", name: "Baton" }, recipientAgentId: current.manager.id, kind: "escalation", content: `自动升级：投递 ${dispatchId}（职责 ${item.workflowNodeId} → 成员 ${item.recipientAgentId}）连续两次遭确定性拒收，最近一次是${kindLabel}错误；自动重试已停止，原投递作为事实保留为已终止。失败摘要：${item.lastError}。请先安排团队成员做具体修复（例如由责任成员清理其引入的受限文件/符号链接、修正交付路径或结果格式），并核对修复后的真实 Artifact；只有确需产品取舍、额外权限或团队无法取得的外部事实时才询问人类。无法修复时在协作记录中明确阻塞原因；失败 Trace 与投递历史均未改写。` });
        this.enqueueDispatch(item.runId, { recipientAgentId: current.manager.id, workflowNodeId: item.workflowNodeId, purpose: "manager", messageIds: [note.id], sourceMessageId: note.id, dedupeKey: "escalate:" + dispatchId });
        addEvent({ type: "dispatch.escalated", runId: item.runId, message: `连续两次确定性拒收，最近一次为${kindLabel}错误；已停止重试并升级项目经理处置。`, data: { dispatchId, failureKind: kind, attempts: item.attempts, errorStreak: item.errorStreak, error: item.lastError } });
        return clone(item);
      });
    },
    retryScheduledDispatches(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt) throw new Error("Run 不存在或任务已归档");
        const retries = journal.select("dispatches", "runId", runId).filter(item => item.status === "queued" && item.nextRetryAt && (["planning", "running", "review"].includes(current.status) || item.interactionOnly));
        if (!retries.length) throw new Error("当前没有等待退避的可重试调用");
        const dispatchIds = retries.map((item) => item.id);
        for (const item of retries) { item.autoRetryCount = 0; item.nextRetryAt = null; item.updatedAt = now(); }
        addEvent({ type: "dispatch.retry_requested", runId, actor: humanMember, message: `人类请求立即重试 ${retries.length} 个等待退避的调用；失败 Trace 与原投递已保留。`, data: { dispatchIds } });
        return { run: clone(current), dispatchIds };
      });
    },
    completeDispatch(dispatchId) {
      return this.transaction(() => {
        const item = journal.get("dispatches", dispatchId);
        if (!item || item.status !== "claimed") throw new Error("投递未领取，不能确认");
        item.status = "done"; item.autoRetryCount = 0; item.updatedAt = now(); item.nextRetryAt = null;
        delete item.continueRequested; delete item.routingError; delete item.routingCorrectionCount; save();
        const current = getRun(item.runId);
        if (current.retryingDispatchId === item.id) {
          delete current.retryingDispatchId;
          const other = journal.select("dispatches", "runId", item.runId).find(value => value.status === 'cancelled' && value.lastError && !value.interactionOnly && !value.escalatedAt && getTrace(value.traceIds.at(-1))?.status === 'failed');
          if (other) { this.failRun(item.runId, other.lastError, 'runtime'); current.failure.dispatchId = other.id; }
          save();
        }
      });
    },
    pendingQuestions(runId) {
      const ids = journal.select("dispatches", "status", "waiting").filter(item => item.runId === runId).map((item) => item.waitingMessageId);
      return clone(ids.map(id=>journal.get('messages',id)).filter(Boolean));
    },
    syncWaiting(runId) {
      const current = getRun(runId), task = getTask(current.taskId);
      const question = this.pendingQuestions(runId).find((item) => item.recipient.type === "human") || this.pendingQuestions(runId).at(-1);
      const previous = current.status;
      current.waitingNodeId = question?.workflowNodeId || null;
      current.waitingConversationId = question?.conversationId || null;
      current.waitingAgentId = question?.recipient.type === "agent" ? question.recipient.id : null;
      if (!["paused", "cancelled", "completed", "failed", "awaiting_acceptance"].includes(current.status)) {
        if (question?.recipient.type === "human") { current.status = "awaiting_human"; task.status = "awaiting_human"; }
        else if (current.status === "awaiting_human") { current.status = "running"; task.status = "running"; }
      }
      save();
      if (current.status === 'awaiting_human' && current.status !== previous) beginWait(runId,current.status,question.createdAt);
    },
    handoffDispatch(dispatchId, recipientAgentId, content, traceId) {
      return this.transaction(() => {
        const delivery = journal.get("dispatches", dispatchId), current = getRun(delivery?.runId);
        if (!delivery || !this.canExecuteDispatch(dispatchId)) throw new Error("当前投递不能交接");
        if (recipientAgentId === delivery.recipientAgentId) throw new Error("不能 @ 自己");
        const sender = runAgent(current, delivery.recipientAgentId);
        if (recipientAgentId === humanMember.id) return this.askQuestion(dispatchId, { audience: "human", question: content }, traceId);
        if (!runAgent(current, recipientAgentId)) throw new Error("交接接收者不属于当前 Run");
        if (delivery.purpose === "consultation") {
          const parent = journal.get("dispatches", delivery.parentDispatchId);
          if (parent?.recipientAgentId === recipientAgentId) {
            const message = this.answerQuestion(current.id, parent.waitingMessageId, content, { type: "agent", id: sender.id, name: sender.name }, traceId);
            this.completeDispatch(dispatchId); return message;
          }
          return this.askQuestion(dispatchId, { audience: "agent", recipientAgentId, question: content }, traceId);
        }
        const message = this.addMessage({ runId: current.id, workflowNodeId: delivery.workflowNodeId, traceId, sender: { type: "agent", id: sender.id, name: sender.name }, recipientAgentId, kind: "handoff", content });
        this.completeDispatch(dispatchId);
        this.enqueueDispatch(current.id, { recipientAgentId, workflowNodeId: this.memberResponsibility(current.id, recipientAgentId) || delivery.workflowNodeId, purpose: recipientAgentId === current.manager.id ? "manager" : "instruction", messageIds: [message.id], sourceMessageId: message.id, dedupeKey: "handoff-message:" + message.id });
        return message;
      });
    },
    askQuestion(dispatchId, consultation, traceId) {
      return this.transaction(() => {
        const delivery = journal.get("dispatches", dispatchId), current = getRun(delivery?.runId);
        if (!delivery || delivery.status !== "claimed") throw new Error("咨询投递未领取");
        const questionType = consultation.questionType || "协作", routingReason = consultation.routingReason || "员工请求转交";
        const considered = Array.isArray(consultation.consideredMemberIds) ? consultation.consideredMemberIds : [];
        const human = consultation.audience === "human", recipientId = consultation.recipientAgentId;
        if (human && getTask(current.taskId).kind === "automation") throw new Error("自动化不接受人类澄清，请咨询经理或其他员工；无法继续则明确报告错误");
        if (!human && consultation.audience !== "agent") throw new Error("咨询受众无效");
        if (!human && (!runAgent(current, recipientId) || recipientId === delivery.recipientAgentId)) throw new Error("消息需要一个可送达的其他成员");
        const sender = runAgent(current, delivery.recipientAgentId);
        const message = this.addMessage({ runId: current.id, workflowNodeId: delivery.workflowNodeId, traceId, conversationId: id("conversation"), sender: { type: "agent", id: sender.id, name: sender.name }, recipientHuman: human, recipientAgentId: human ? null : recipientId, kind: human ? "clarification_question" : "agent_consultation", content: consultation.question, questionType, routingReason, consideredMemberIds: considered });
        delivery.autoRetryCount = 0; delete delivery.continueRequested;
        delivery.status = "waiting"; delivery.waitingMessageId = message.id; delivery.updatedAt = now(); delivery.messageIds.push(message.id);
        delete delivery.routingError; delete delivery.routingCorrectionCount;
        if (!human) {
          this.enqueueDispatch(current.id, { recipientAgentId: recipientId, workflowNodeId: this.memberResponsibility(current.id, recipientId) || delivery.workflowNodeId, purpose: "consultation", messageIds: [message.id], sourceMessageId: message.id, parentDispatchId: delivery.id, dedupeKey: "question:" + message.id });
        }
        this.syncWaiting(current.id);
        if (human && current.status === 'awaiting_human') {
          const task = getTask(current.taskId);
          notify({id:message.id, type:'run.awaiting_human', runId:current.id, taskId:task.id, title:task.title});
        }
        return message;
      });
    },
    answerQuestion(runId, questionId, content, sender, traceId = null, attachmentIds = []) {
      return this.transaction(() => {
        const current = getRun(runId), question = journal.get("messages", questionId);
        const waiting = journal.select("dispatches", "runId", runId).find(item => item.status === "waiting" && item.waitingMessageId === questionId);
        if (!current || getTask(current.taskId).archivedAt || !waiting || (sender.type !== "human" && question?.recipient.id !== sender.id) || question?.recipient.type !== sender.type) throw new Error("不存在匹配的待回答问题");
        const message = this.addMessage({ runId, workflowNodeId: question.workflowNodeId, conversationId: question.conversationId, replyToMessageId: questionId, traceId, sender, recipientAgentId: question.sender.id, kind: sender.type === "human" ? "clarification_answer" : "consultation_answer", content, attachmentIds });
        waiting.status = "queued"; waiting.waitingMessageId = null; waiting.nextRetryAt = null; waiting.messageIds.push(message.id); waiting.updatedAt = now();
        this.syncWaiting(runId); return message;
      });
    },
    updateRunMembers(runId, input = {}) {
      return this.transaction(() => {
        const current=getRun(runId), task=getTask(current?.taskId);
        if(!current || task.archivedAt || ["completed","cancelled"].includes(current.status)) throw new Error("当前任务状态不允许修改成员");
        if(!input || Object.keys(input).some(key=>key!=="memberAgentIds") || !Array.isArray(input.memberAgentIds) || new Set(input.memberAgentIds).size!==input.memberAgentIds.length || input.memberAgentIds.some(id=>typeof id!=="string"))throw new Error("请提供不重复的 memberAgentIds 数组");
        const selected=input.memberAgentIds.map(agentId => agentId === current.manager.sourceAgentId ? current.manager.id : agentId);
        if(new Set(selected).size!==selected.length)throw new Error("请勿重复选择同一员工");
        if(!selected.includes(current.manager.id))throw new Error("任务必须保留当前项目经理");
        const before=current.participants.filter(item=>item.type==="agent" && !(current.removedParticipantIds || []).includes(item.id));
        const removed=before.filter(item=>!selected.includes(item.id));
        for(const member of removed) {
          if(journal.select("traces", "runId", runId).some(trace => trace.agentId===member.id&&trace.status==="running") || journal.select("dispatches", "runId", runId).some(delivery => delivery.recipientAgentId===member.id&&!["done","cancelled"].includes(delivery.status)))throw new Error(`「${member.name}」仍有执行、待处理或等待回复的投递，暂不能移除`);
        }
        const added=selected.filter(id=>!before.some(member=>member.id===id));
        for(const agentId of added) {
          const employee=currentEmployee(agentId);
          if(!employee || employee.status!=="active")throw new Error("新增成员必须是可用数字员工");
          const frozen=current.participants.find(item=>item.id===agentId);
          if(!frozen){assertRuntimeEnabled(resolveAgentRuntime(employee.runtime));current.participants.push({...withRoleSnapshot(employeeConfiguration(employee)),type:"agent"});}
        }
        current.removedParticipantIds=current.participants.filter(item=>item.type==="agent"&&!selected.includes(item.id)).map(item=>item.id);
        task.updatedAt=now();
        addEvent({type:"run.members_updated",runId,actor:humanMember,message:"人类更新了当前任务成员；历史快照和记录保留。",data:{addedAgentIds:added,removedAgentIds:removed.map(item=>item.id)}});
        save();return {runId,memberAgentIds:selected,members:current.participants.filter(item=>item.type==="agent"&&selected.includes(item.id)).map(({id,name,kind})=>({id,name,kind}))};
      });
    },
    assertRunAttachmentUpload(runId) {
      const run = getRun(runId), task = getTask(run?.taskId);
      if (!run || task.archivedAt || task.kind === 'automation' || run.status === 'failed') throw new Error('当前任务不接受附件，请先处理任务状态');
    },
    registerRunAttachment(runId, record) {
      this.assertRunAttachmentUpload(runId);
      if (!record || !/^attachment_[a-f0-9-]{36}$/.test(record.id) || typeof record.name !== 'string' || !record.name.trim() || /[/\\\0]/.test(record.name) || record.path !== `attachments/${record.id}/${record.name}` || !Number.isSafeInteger(record.bytes) || record.bytes < 0 || record.bytes > 20*1024*1024 || !/^[a-f0-9]{64}$/.test(record.sha256)) throw new Error('附件元数据无效');
      if (state.runAttachments.some(item => item.id === record.id)) throw new Error('附件已存在');
      const item = {...clone(record), runId, createdAt:now()}; state.runAttachments.push(item); save(); return clone(item);
    },
    getRunAttachment(runId, attachmentId) {
      const record = journal.select("runAttachments", "runId", runId).find(item => item.id === attachmentId);
      if (!record) throw new Error('附件不属于当前任务或不存在');
      return clone(record);
    },
    submitHumanMessage(runId, input, { initialize = false, actor = humanMember } = {}) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (input.content !== undefined && typeof input.content !== "string") throw new Error("消息内容必须为文本");
        for (const key of ["recipientAgentId", "replyToMessageId"]) if (input[key] != null && typeof input[key] !== "string") throw new Error(`${key} 必须为文本 ID`);
        const attachmentIds = input.attachmentIds ?? [];
        if (!Array.isArray(attachmentIds) || attachmentIds.length > 10 || new Set(attachmentIds).size !== attachmentIds.length || attachmentIds.some(value => typeof value !== "string")) throw new Error("每条消息最多 10 个不重复的附件");
        const clientRequestId = input.clientRequestId;
        if (clientRequestId !== undefined && (typeof clientRequestId !== "string" || !/^[A-Za-z0-9_-]{8,100}$/.test(clientRequestId))) throw new Error("clientRequestId 必须为 8–100 位字母、数字、下划线或连字符");
        const fingerprint = clientRequestId === undefined ? null : createHash("sha256").update(JSON.stringify({ content: input.content ?? "", recipientAgentId: input.recipientAgentId ?? null, replyToMessageId: input.replyToMessageId ?? null, attachmentIds: input.attachmentIds ?? [] })).digest("hex");
        const previous = clientRequestId === undefined ? null : journal.select("messages", "clientRequestId", clientRequestId).find(message => message.runId === runId && message.sender.id === actor.id);
        if (previous) {
          if (previous.clientRequest.fingerprint !== fingerprint) throw Object.assign(new Error("clientRequestId 已用于不同的协作内容、接收人、回复或附件"), { code: "CLIENT_REQUEST_CONFLICT" });
          return { ...clone(previous.clientRequest.receipt), message: clone(previous), replayed: true };
        }
        if (!current || task.archivedAt) throw new Error("任务已归档，不接受新消息");
        if (task.kind === "automation") throw new Error("自动化不接受人类协作消息");
        if (current.status === "failed") throw new Error("任务因错误中断，请先重试失败员工；当前不能发送消息或 @ 其他成员");
        if (!input.replyToMessageId && this.pendingQuestions(runId).some(question => question.recipient.type === "human")) throw new Error("任务正在等待人类澄清，请先回复待回答问题，不能追加新指令");
        // Keep first-send initialization in the same atomic command. Replays
        // return above without creating dispatches or waking execution.
        if (initialize) this.initializeDispatches(runId);
        const receipt = result => {
          if (clientRequestId === undefined) return result;
          const saved = journal.get("messages", result.message.id);
          const { message, ...flags } = result;
          saved.clientRequestId = clientRequestId;
          saved.clientRequest = { fingerprint, receipt: flags };
          return { ...result, message: clone(saved), replayed: false };
        };
        const interactionOnly = ["completed", "cancelled", "paused"].includes(current.status);
        if (current.status === "awaiting_acceptance" && !input.replyToMessageId) {
          current.status = "running"; current.deliveryReview = null; current.acceptanceRequest = null; task.status = "running"; task.updatedAt = now();
          addEvent({ type: "run.acceptance_reopened", runId, actor, message: "人类追加消息，重新进入团队协作并等待新的验收结论。", data: {} });
        }
        if (input.replyToMessageId) return receipt({ message: this.answerQuestion(runId, input.replyToMessageId, input.content, { type: "human", id: actor.id, name: actor.name }, null, input.attachmentIds), resumed: current.status !== "paused", queued: true });
        const recipientId = input.recipientAgentId ?? current.manager.id;
        const recipient = runAgent(current, recipientId);
        if (!recipient) throw new Error("消息接收者不属于当前 Run");
        if (interactionOnly && getAgent(recipient.sourceAgentId || recipient.id)?.status === "deleted") throw new Error("此员工已删除，任务结束后不再接收新答疑");
        const message = this.addMessage({ runId, sender: {type:"human",id:actor.id,name:actor.name}, recipientAgentId: recipientId, content: input.content, attachmentIds: input.attachmentIds, kind: interactionOnly ? "inquiry" : "instruction" });
        const ownNode = this.memberResponsibility(runId, recipientId);
        if (interactionOnly) {
          this.enqueueDispatch(runId, { recipientAgentId: recipientId, workflowNodeId: ownNode || task.workflowSnapshot.nodes[0].id, purpose: "inquiry", messageIds: [message.id], sourceMessageId: message.id, dedupeKey: "message:" + message.id });
        } else if (recipientId === current.manager.id) {
          this.enqueueDispatch(runId, { recipientAgentId: current.manager.id, workflowNodeId: task.workflowSnapshot.nodes[0].id, purpose: "manager", messageIds: [message.id], sourceMessageId: message.id, dedupeKey: "message:" + message.id });
        } else {
          this.enqueueDispatch(runId, { recipientAgentId: recipientId, workflowNodeId: ownNode || current.currentFocus?.nodeId || task.workflowSnapshot.nodes[0].id, purpose: "instruction", messageIds: [message.id], sourceMessageId: message.id, dedupeKey: "message:" + message.id });
        }
        this.syncWaiting(runId); return receipt({ message, queued: true, resumed: false, interactionOnly });
      });
    },
    confirmAutomationCompletion(runId, triggerId) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (!current || task.kind !== "automation" || current.status !== "awaiting_acceptance" || !this.canCompleteRun(runId)) throw new Error("自动确认只能用于已结束执行的自动化待验收记录");
      current.status = "completed"; current.completedAt = now(); current.confirmedAt = current.completedAt; current.confirmedBy = "automation"; current.confirmedByTriggerId = triggerId;
      current.summary = "下一轮执行前已自动确认完成。"; current.currentFocus = null;
      task.status = "done"; task.updatedAt = now();
      addEvent({ type: "run.completed", runId, message: current.summary, data: { confirmedAt: current.confirmedAt, triggerId, completion: "automatic" } }); save(); return clone(current);
    },
    confirmRunCompletion(runId, actor = humanMember) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || task.archivedAt || current.status !== "awaiting_acceptance") throw new Error("请在人类验收阶段确认完成");
        this.settleCoordinationFollowups(runId);
        current.status = "completed"; current.completedAt = now(); current.confirmedAt = current.completedAt; current.confirmedBy = actor.id;
        current.summary = "人类已验收并确认任务完成。";
        current.currentFocus = null;
        task.status = "done"; task.updatedAt = now();
        addEvent({ type: "run.completed", runId, actor, message: "人类已验收并确认任务完成。", data: { confirmedAt: current.confirmedAt } }); save(); return clone(current);
      });
    },
    recordDeliveryReview(runId, traceId, input) {
      const current = getRun(runId);
      current.deliveryReview = { ...clone(input), traceId };
      save(); return clone(current.deliveryReview);
    },
    // Platform-created coordination follow-ups (deferred-decision revisits,
    // format corrections, delivery notices) exist only to continue coordination.
    // A concluded Run makes them unclaimable forever, so the terminal decision
    // legitimately cancels them with an audit record — never silently.
    settleCoordinationFollowups(runId) {
      const pending = journal.select("dispatches", "runId", runId).filter(item => item.coordinationFollowup && !["done", "cancelled"].includes(item.status));
      if (!pending.length) return [];
      for (const item of pending) { item.status = "cancelled"; item.nextRetryAt = null; item.updatedAt = now(); }
      addEvent({ type: "dispatch.coordination_followups_settled", runId, message: "终止安排或人类确认已取代未执行的平台协调复核投递；这些投递已取消并保留记录。", data: { dispatchIds: pending.map((item) => item.id) } });
      save(); return pending.map((item) => item.id);
    },
    requestHumanAcceptance(runId, { traceId = null, summary = "项目经理已提交人类验收。" } = {}) {
      const current = getRun(runId), task = getTask(current.taskId);
      if (current.status === 'failed' || journal.select("traces", "runId", runId).some(item => item.status === 'running') || journal.select("dispatches", "runId", runId).some(item => !['done', 'cancelled'].includes(item.status) && !item.deferredRevisit)) throw Object.assign(new Error("仍有成员执行、排队或等待答复，不能提交验收"), { code: 'COORDINATION_PENDING' });
      if (task.kind === "automation" && summary === "项目经理已提交人类验收。") summary = "项目经理已完成本轮交付。";
      this.settleCoordinationFollowups(runId);
      const entering = current.status !== "awaiting_acceptance";
      current.acceptanceRequest = { traceId, summary, requestedAt: now(), managerAgentId: current.manager.id };
      current.status = "awaiting_acceptance"; current.summary = summary;
      task.status = "awaiting_acceptance"; task.updatedAt = now();
      const event = addEvent({type:"run.awaiting_acceptance",runId,actor:{type:"agent",id:current.manager.id,name:current.manager.name},
        message:summary,data:{acceptanceRequest:clone(current.acceptanceRequest)}});
      save();
      if (entering) {
        beginWait(runId,current.status,current.acceptanceRequest.requestedAt);
        notify({id:event.id,type:event.type,runId,taskId:task.id,title:task.title});
      }
      return clone(current);
    },
    canCompleteRun(runId) { return !journal.select("traces", "runId", runId).some(item => item.status === "running") && !journal.select("dispatches", "runId", runId).some(item => !["done", "cancelled"].includes(item.status)); },
    assertTaskDeletionAllowed(taskId, {automationId} = {}) { const task = getTask(taskId); if (!task) throw new Error("Task 不存在"); if (task.kind === "automation" && task.automationId !== automationId) throw new Error("自动化任务请从已停用的自动化中统一删除"); const blockedBy = taskDeletionBlock(taskId); if (blockedBy) throw new Error(taskDeletionError(blockedBy)); return taskReadModel(task); },
    deleteTasks(taskIds, options) {
      const selected=new Set(taskIds), tasks=taskIds.map(taskId=>this.assertTaskDeletionAllowed(taskId,options));
      const runIds=new Set(taskIds.flatMap(taskId=>journal.select('runs','taskId',taskId).map(run=>run.id)));
      state.tasks=state.tasks.filter(item=>!selected.has(item.id)); state.runs=state.runs.filter(item=>!runIds.has(item.id));
      for(const name of ['traces','artifacts','messages','runAttachments','dispatches','decisions','events'])state[name]=state[name].filter(item=>!runIds.has(item.runId));
      save(); return {tasks,runIds:[...runIds]};
    },
    deleteTask(taskId, options) { const result=this.deleteTasks([taskId],options);return {task:result.tasks[0],runIds:result.runIds}; },
    getExecutionLogs(query={}) {
      const page=persistence.executionLogPage(query), sample={events:[],communicationEvents:[],runs:[],tasks:[],communicationConversations:[],communicationDeliveries:[]};
      const seen=new Map();
      const include=(name,id)=>{if(!id)return;let ids=seen.get(name);if(!ids)seen.set(name,ids=new Set());if(ids.has(id))return;ids.add(id);const row=journal.get(name,id);if(row)sample[name].push(row);return row;};
      for(const {collection,event} of page.rows){sample[collection].push(event);if(collection==='events'){const run=include('runs',event.runId)||getRun(event.runId);if(run)include('tasks',run.taskId);}else{include('communicationConversations',event.conversationId);include('communicationDeliveries',event.deliveryId);}}
      const result=executionLogs(sample,{...query,before:null});return {...result,hasMore:page.hasMore};
    },
    subscribeWorkspaceChanges(listener) {
      return journal.onCommit(changes => {
        const topics = new Set();
        for (const name of changes.keys()) {
          if (name === 'events') topics.add('console');
          else if (name === 'communicationEvents') topics.add('chat-console');
          else if (name.startsWith('communication')) topics.add('chats');
          else if (['tasks','runs','dispatches','traces','messages','decisions','artifacts'].includes(name)) topics.add('tasks');
          else if (['automations','automationTriggers'].includes(name)) topics.add('automations');
        }
        if (topics.size) listener(topics);
      });
    },
    snapshot: () => clone(state), subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }, subscribeNotifications(listener) { notificationListeners.add(listener); return () => notificationListeners.delete(listener); }, addEvent,
    listAgents: () => state.agents.filter(item => item.status !== "deleted").map(employeeConfiguration), listTeams: () => clone(state.teams.map((item) => {
      const { managerAgentId, ...team } = item, memberAgentIds = teamMembers(item);
      return { ...team, memberAgentIds, members: memberAgentIds.map(value => ({ ...employeeConfiguration(getAgent(value)), type: "agent" })) };
    })), listTasks: () => state.tasks.filter(task => task.kind !== "automation").map(taskReadModel), listWorkflowTemplates: () => clone(state.workflowTemplates), timeline: (runId = null) => clone(runId ? journal.select("events", "runId", runId) : state.events),
    listRuns: () => clone(state.runs.map((item) => ({ ...item, task: taskReadModel(getTask(item.taskId)), traceCount: journal.select("traces", "runId", item.id).length, ...persistence.artifactCounts(item.id) }))),
    getRun(runId) { const item = getRun(runId); if (!item) throw new Error("Run 不存在"); return clone(item); }, getTask(taskId) { const item = getTask(taskId); if (!item) throw new Error("任务不存在"); return taskReadModel(item); }, getRunAgent(runId, agentId) { return clone(currentRunAgent(getRun(runId), agentId)); },
    getRunTask(runId) { const current = getRun(runId); if (!current) throw new Error("Run 不存在"); const task = getTask(current.taskId); return clone({ ...taskReadModel(task), memberAgentIds: current.participants.filter(item=>item.type==="agent" && !(current.removedParticipantIds || []).includes(item.id)).map(item=>item.id), taskWorkspacePath: task.workspacePath, workspacePath: current.workspacePath || task.workspacePath, deletionBlockedBy: taskDeletionBlock(task.id) }); },
    // Scheduling needs facts, not the UI's expanded history or employee configuration.
    hasRunTraces(runId) { return journal.select("traces", "runId", runId, {idsOnly:true}).length > 0; },
    getRunMessage(runId, messageId) { const item=journal.get('messages',messageId);return clone(item?.runId===runId?item:null); },
    latestRunMessageId(runId) { return journal.select('messages','runId',runId,{last:1})[0]?.id || null; },
    getPreviousArtifactVersion(runId, artifactId) {
      const current = this.getRunArtifact(runId, artifactId);
      if (!current || current.deleted || current.version < 2) return null;
      const previousId = persistence.artifactVersionId(runId, current.name, current.version - 1);
      return previousId ? this.getRunArtifact(runId, previousId) : null;
    },
    getRunArtifact(runId, artifactId) { const item=journal.get('artifacts',artifactId);return clone(item?.runId===runId?item:null); },
    getRunExecutionContext(runId) {
      if (!getRun(runId)) throw new Error("Run 不存在");
      return {
        traces: journal.select("traces", "runId", runId,{last:18}).map(({id,workflowNodeId,agentId,type,status,error}) => ({id,workflowNodeId,agentId,type,status,error})),
        dispatches: journal.select("dispatches", "runId", runId).filter(item => !['done','cancelled'].includes(item.status)).map(({id,recipientAgentId,workflowNodeId,purpose,status}) => ({id,recipientAgentId,workflowNodeId,purpose,status})),
        artifacts: persistence.visibleArtifactIds(runId).map(id=>journal.get("artifacts",id)).map(({name,deleted,sha256,bytes}) => ({name,deleted,sha256,bytes})),
        pendingQuestions: this.pendingQuestions(runId),
        decisions: journal.select("decisions", "runId", runId).map(item => clone(item))
      };
    },
    // Scope checks precede aggregation so an unknown ID never returns a misleading zero.
    getUsage(scope = {},query = {}) {
      if (scope.taskId && !getTask(scope.taskId)) throw Error('任务不存在');
      if (scope.runId && getRun(scope.runId)?.taskId !== scope.taskId) throw Error('Run 不属于当前任务');
      if (scope.agentId && !getAgent(scope.agentId)) throw Error('员工不存在');
      if (scope.automationId && !journal.get('automations',scope.automationId)) throw Error('自动化不存在');
      return usageReport(persistence,scope,query);
    },
    // Replace the last observed snapshot even when cancellation has already changed status.
    recordTraceUsage(traceId,usage,cumulative) {
      const trace = getTrace(traceId);
      if (!trace || trace.runtime?.provider !== usage.provider) throw Error('调用用量与 Trace 不匹配');
      trace.usage = {...clone(usage),scope:'invocation'};
      if (cumulative) {
        const session = getRun(trace.runId).memberSessions?.[trace.agentId];
        if (session?.lastTraceId === traceId && session.sessionId === trace.providerSessionId) session.usageBaseline = clone(cumulative);
      }
      save();
    },
    getRunSummary(runId) {
      const current=getRun(runId);if(!current)throw new Error('Run 不存在');
      const traceCounts=persistence.traceCounts(runId),latest=new Map();
      for(const member of current.participants.filter(item=>item.type==='agent')) {
        const id=persistence.findEntities('traces',{runId,agentId:member.id},{last:true,limit:1})[0];if(id)latest.set(member.id,getTrace(id));
      }
      const acceptanceId=current.acceptanceRequest?.traceId;if(acceptanceId&&!Array.from(latest.values()).some(t=>t.id===acceptanceId)){const trace=getTrace(acceptanceId);if(trace)latest.set(acceptanceId,trace);}
      const dispatches=['queued','claimed','waiting','failed'].flatMap(status=>journal.select('dispatches','status',status)).filter(item=>item.runId===runId);if(current.failure?.dispatchId&&!dispatches.some(item=>item.id===current.failure.dispatchId)){const item=journal.get('dispatches',current.failure.dispatchId);if(item)dispatches.push(item);}
      return clone({run:{...current,task:this.getRunTask(runId),traceCounts,traceCount:Object.values(traceCounts).reduce((n,value)=>n+value,0),...persistence.artifactCounts(runId)},
        providerRetryHistory:persistence.providerRetryHistory(runId).map(row=>({...row, recipientAgentId:journal.get("dispatches",row.dispatchId)?.recipientAgentId})),
        traces:[...latest.values()], dispatches:dispatches.map(dispatchView), pendingQuestions:this.pendingQuestions(runId),
        artifacts:[], messages:[], decisions:[], events:[], failureEvents:[], deletedAgentIds:state.agents.filter(item=>item.status==='deleted').map(item=>item.id)});
    },
    getRunCollaboration(runId,{before=null,limit=30,human=false}={}) {
      const current=getRun(runId);if(!current)throw new Error('Run 不存在');
      if(!Number.isInteger(limit)||limit<1||limit>100)throw new Error('协作分页大小必须在 1 至 100 之间');
      const page = persistence.collaborationPage(runId, {before,limit,human});
      return clone({...page,workspace:collaborationWorkspace(current, page.selected)});
    },
    getRunTimeline(runId, options = {}) {
      const run = getRun(runId);
      if (!run) throw new Error('Run 不存在');
      const query = timelineQuery(options);
      const {selected, ...pagination} = persistence.runTimelinePage(runId, query);
      const messageIds = selected.filter(row => row.collection === 'messages').map(row => row.id);
      const workspace = messageIds.length ? collaborationWorkspace(run, messageIds) : null;
      const events = persistence.runTimelineEvents(runId, selected.filter(row => row.collection === 'events').map(row => row.id));
      const get = (collection,id) => collection === 'events' ? events.get(id) : journal.get(collection,id);
      return {...pagination, items:timelineRows(selected, run, workspace, get)};
    },
    getRunArtifacts(runId,{before=null,limit=20}={}) {
      if(!getRun(runId))throw new Error('Run 不存在');if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('分页大小无效');
      const {ids,...page}=persistence.artifactPage(runId,before,limit);
      return {...page,items:ids.map(id=>clone(journal.get('artifacts',id))),nextBefore:ids.at(-1)||null};
    },
    getRunTrace(runId,traceId){const trace=getTrace(traceId);if(!trace||trace.runId!==runId)throw new Error('Trace 不属于当前 Run');return clone(trace);},
    getRunWorkspace(runId, { summary = false } = {}) { const current = getRun(runId); if (!current) throw new Error("Run 不存在"); const traces = journal.select("traces", "runId", runId).map((item) => ({ ...item, agent: { id: item.agentId, name: current.participants.find(member=>member.id===item.agentId)?.name, ...(item.runtime ? { runtime: item.runtime } : {}) } })); const artifacts = persistence.visibleArtifactIds(runId).map(id=>journal.get("artifacts",id)).map((item) => (summary ? { ...item } : { ...item, trace: getTrace(item.traceId), agent: { id: item.ownerAgentId, name: current.participants.find(member=>member.id===item.ownerAgentId)?.name } })); return clone({ deletedAgentIds: state.agents.filter(item => item.status === "deleted").map(item => item.id), failureEvents: journal.select("events", "runId", runId).filter(event => event.type === "trace.failed").slice(-20).map(consoleAuditProjection), pendingQuestions: this.pendingQuestions(runId), dispatches: this.listDispatches(runId), run: { ...current, participants: current.participants.map(member => member.type === "agent" ? currentRunAgent(current, member.id) || member : member), manager: currentRunAgent(current, current.manager.id) || current.manager, task: this.getRunTask(runId), ...persistence.artifactCounts(runId) }, traces, artifacts, messages: journal.select("messages", "runId", runId), decisions: journal.select("decisions", "runId", runId), events: journal.select("events", "runId", runId).filter(item => (!summary || ["dispatch.retry_scheduled", "dispatch.retry_requested", "dispatch.retry_stopped", "dispatch.escalated", "dispatch.coordination_followups_settled", "session.reset", "session.runtime_changed", "run.completed", "run.awaiting_acceptance", "run.acceptance_reopened", "run.recovered", "run.cancelled", "run.paused", "run.resumed", "run.inquiries_cancelled", "run.failed", "run.retry_requested", "run.orchestration_retry_requested", "run.reassessment_requested"].includes(item.type))) }); },
    createWorkflowTemplate(input = {}) { validateWorkflowInput(input); const item = workflow(input, {current: true,enforceBranches:true}); if (state.workflowTemplates.some((candidate) => candidate.name === item.name)) throw new Error("工作流名称必须唯一"); state.workflowTemplates.push(item); save(); return clone(item); },
    updateWorkflowTemplate(templateId, input = {}) { const current = journal.get("workflowTemplates", templateId); if (!current) throw new Error("工作流不存在"); validateWorkflowInput(input); Object.assign(current, workflow(input, { templateId, system: current.system, current: true,enforceBranches:true })); save(); return clone(current); },
    deleteWorkflowTemplate(templateId) {
      const current = journal.get("workflowTemplates", templateId);
      if (!current) throw new Error("工作流不存在");
      const references = state.tasks.filter(task => task.workflowTemplateId === templateId);
      if (references.length) throw new Error(`工作流仍被 ${references.length} 个 Task 的冻结快照引用，不能删除`);
      return this.transaction(() => {
        state.workflowTemplates = state.workflowTemplates.filter(item => item.id !== templateId);
        addEvent({ type: "configuration.workflow_deleted", actor: humanMember, message: "人类删除了未使用的工作流", data: { workflowTemplateId: templateId } });
        return clone(current);
      });
    },
    createAgent(input = {}) {
      if(Object.hasOwn(input,"roleId"))throw new Error("roleId 已废弃，请使用 roleIds 数组");
      if(Object.hasOwn(input,"repository"))throw new Error("员工不再绑定仓库，请将仓库说明写入提示词");
      const name = text(input.name, "数字员工名称"), kind = input.kind === undefined ? "business" : input.kind;
      if (!["business", "manager"].includes(kind)) throw new Error("数字员工类型无效");
      if (input.status !== undefined && !['active','inactive'].includes(input.status)) throw new Error('数字员工状态无效');
      const item = { ...agent(id("agent"), name, input.description?.trim() || "一个等待被赋予使命的数字员工。", ["violet", "cyan", "amber", "blue", "green"][state.agents.length % 5], input.runtime?.provider || "claude-code", kind), systemPrompt: input.systemPrompt?.trim() || input.description?.trim() || "评估输入并完成可核验交付，信息不足时向合适成员咨询。", capabilities: Array.isArray(input.capabilities) ? input.capabilities : [], roleIds: assertRoleBindings(input.roleIds), runtime: bindRuntime(input.runtime) };
      effectiveRuntime(item);item.status=input.status ?? 'active';state.agents.push(item); save(); return clone(item);
    },
    updateAgent(agentId, input = {}) {
      if(Object.hasOwn(input,"roleId"))throw new Error("roleId 已废弃，请使用 roleIds 数组");
      if(Object.hasOwn(input,"repository"))throw new Error("员工不再绑定仓库，请将仓库说明写入提示词");
      const stored = getAgent(agentId), current = clone(stored);
      if (!current || current.status === "deleted") throw new Error("数字员工不存在或已删除");
      if(input.kind!==undefined && !["business","manager"].includes(input.kind))throw new Error("员工类型只支持普通员工和项目经理");
      if (input.status !== undefined && !["active", "inactive"].includes(input.status)) throw new Error("数字员工状态无效");
      if(!["business","manager"].includes(input.kind || current.kind))throw new Error("旧研发类型已废弃，请显式保存为普通员工");
      delete current.repository;
      if (input.kind) current.kind = input.kind;
      if (input.systemPrompt !== undefined) current.systemPrompt = String(input.systemPrompt).trim();
      if (input.name !== undefined) { current.name = text(input.name, "数字员工名称"); current.initials = Array.from(current.name).slice(0, 2).join("").toUpperCase(); }
      if (input.description !== undefined) current.description = input.description;
      if (input.capabilities) current.capabilities = input.capabilities;
      if (input.roleIds !== undefined) current.roleIds = assertRoleBindings(input.roleIds);
      if (input.runtime) current.runtime = bindRuntime(input.runtime);
      if (input.status) current.status = input.status;
      effectiveRuntime(current);Object.assign(stored, current); delete stored.repository; save(); return clone(current);
    },
    registerExtensions(entries) {
      return this.transaction(() => {
        for (const entry of entries) {
          if (!['plugin','mcp'].includes(entry.kind) || !/^[0-9a-f-]{36}$/.test(entry.id || '') || !entry.name || !Array.isArray(entry.providers) || !entry.createdAt) throw new Error('扩展目录元信息无效');
          if (this.isExtensionRemoved(entry.kind, entry.id) || state.extensionCatalog.some(item => item.id === entry.id)) throw new Error('扩展版本已登记或已删除');
          const fields = ['id','kind','name','description','createdAt','providers','compatibility','source','version','components','warnings'];
          state.extensionCatalog.push({...clone(Object.fromEntries(fields.filter(key=>entry[key] !== undefined).map(key=>[key,entry[key]]))),deletedAt:null});
        }
      });
    },
    hasRoleRuntimeBinding(roleId,provider) { return Boolean(state.roles.find(role=>role.id===roleId)?.extensionBindings?.[provider]); },
    ensureRoleRuntimeBinding(roleId,provider,selection,binding) {
      const role=state.roles.find(item=>item.id===roleId);if(!role)throw new Error('绑定的角色不存在');
      if(JSON.stringify(role.extensionSelection)!==JSON.stringify(selection))throw new Error('角色扩展选择已变化，请重新提交');
      if(role.extensionBindings?.[provider])return;
      if(!RUNTIME_IDS.includes(provider))throw new Error('角色 Runtime 无效');
      const checked=validateRoleExtensions({extensionSelection:selection,extensionBindings:{[provider]:binding}});
      (role.extensionBindings ||= {})[provider]=checked.extensionBindings[provider];save();
    },
    refreshExtensionCompatibility(kind,extensionId,metadata) {
      const entry=state.extensionCatalog.find(item=>item.kind===kind && item.id===extensionId && !item.deletedAt);
      if(!entry)throw new Error('扩展未安装或已删除');
      if(metadata.id!==extensionId || !Array.isArray(metadata.providers) || metadata.providers.some(provider=>!RUNTIME_IDS.includes(provider)))throw new Error('扩展兼容性摘要无效');
      for(const key of ['providers','compatibility','components','warnings'])if(metadata[key]!==undefined)entry[key]=clone(metadata[key]);
      save();return clone(entry);
    },
    getExtension(kind, extensionId) { return clone(state.extensionCatalog.find(item=>item.kind===kind && item.id===extensionId && !item.deletedAt) || null); },
    listExtensions(kind) { return clone(state.extensionCatalog.filter(item=>(!kind || item.kind===kind) && !item.deletedAt)); },
    queryExtensions(kind, input = {}) {
      if (!['all','unused'].includes(input.usage ?? 'all') || !['plugin','mcp'].includes(kind) || typeof (input.search ?? '') !== 'string' || (input.search || '').length > 200 || !Number.isSafeInteger(input.page ?? 1) || (input.page ?? 1) < 1) throw new Error('目录查询参数无效');
      const key=kind==='plugin'?'pluginIds':'mcpIds';
      const excludeIds=input.usage==='unused' ? [...new Set([...state.agents.filter(agent=>agent.status!=='deleted').flatMap(agent=>agent.runtime?.extensionSelection?.[key] || []),...state.roles.flatMap(role=>role.extensionSelection?.[key] || [])])] : [];
      return persistence.queryExtensions(kind, {search:input.search || '',page:input.page ?? 1,excludeIds});
    },
    isExtensionRemoved(kind, extensionId) {
      return state.extensionRemovals.some(item => item.kind === kind && item.id === extensionId);
    },
    replaceRoleExtensions(replacements,bindings=[]) {
      const users=state.roles.filter(role=>replacements.some(item=>role.extensionSelection?.[(item.kind || 'plugin')==='plugin'?'pluginIds':'mcpIds']?.includes(item.previousId)));
      if(bindings.length!==users.length || users.some(role=>!bindings.some(binding=>binding.roleId===role.id && JSON.stringify(binding.previousSelection)===JSON.stringify(role.extensionSelection))))throw new Error('角色扩展配置已变化，请重试');
      for(const binding of bindings)this.updateRole(binding.roleId,binding);
    },
    replacePluginExtensions(replacements,bindings,roleBindings=[]) {
      return this.transaction(()=>{
        this.replaceRoleExtensions(replacements,roleBindings);
        const ids=replacements.map(item=>item.previousId);
        if(!ids.length || new Set(ids).size!==ids.length || replacements.some(item=>this.isExtensionRemoved('plugin',item.previousId) || !item.id || item.id===item.previousId))throw new Error('插件配置已变化，请重新检查');
        const users=state.agents.filter(item=>item.status!=="deleted" && item.runtime?.extensionSelection?.pluginIds?.some(id=>ids.includes(id)));
        if(bindings.length!==users.length || users.some(item=>!bindings.some(binding=>binding.agentId===item.id && JSON.stringify(binding.previousRuntime)===JSON.stringify(item.runtime))))throw new Error('员工配置已变化，本次插件更新未应用');
        for(const binding of bindings)this.updateAgent(binding.agentId,{runtime:binding.runtime});
        const actor={type:'system',id:'plugin-updater',name:'插件更新'};
        for(const item of replacements)this.removeExtension({kind:'plugin',id:item.previousId,name:item.name},actor);
        const employees=users.map(({id,name})=>({id,name}));
        addEvent({type:'configuration.plugins_updated',actor,message:'插件已更新；当前员工使用新版本，冻结历史保持不变',data:{plugins:replacements.map(({id,previousId,name})=>({id,previousId,name})),employees}});
        return {plugins:replacements.map(({id,previousId,name})=>({id,previousId,name})),employees};
      });
    },
    planExtensionImport(candidates,current) {
      const origin=item=>item.source?.origin?.url || item.source?.url;
      const identity=item=>JSON.stringify([item.kind,item.kind==='plugin'?origin(item):null,item.name]);
      if(new Set(candidates.map(identity)).size!==candidates.length)throw new Error('本批次包含重复安装名称，请调整名称后重新导入');
      const candidateIds=new Set(candidates.map(item=>item.id));
      const active=current.filter(item=>!candidateIds.has(item.id) && !this.isExtensionRemoved(item.kind,item.id));
      const replacements=candidates.flatMap(next=>active.filter(old=>identity(old)===identity(next)).map(old=>({kind:next.kind,id:next.id,previousId:old.id,name:next.name})));
      const maps=Object.fromEntries(['plugin','mcp'].map(kind=>[kind,new Map(replacements.filter(item=>item.kind===kind).map(item=>[item.previousId,item.id]))]));
      const users=this.listAgents().filter(item=>['plugin','mcp'].some(kind=>item.runtime?.extensionSelection?.[kind==='plugin'?'pluginIds':'mcpIds']?.some(id=>maps[kind].has(id))));
      const bindings=users.map(item=>({agentId:item.id,previousRuntime:item.runtime,selection:Object.fromEntries(['plugin','mcp'].map(kind=>{
        const key=kind==='plugin'?'pluginIds':'mcpIds';
        return [key,[...new Set(item.runtime.extensionSelection[key].map(id=>maps[kind].get(id)||id))]];
      }))}));
      return {replacements,bindings};
    },
    replaceImportedExtensions(replacements,bindings,roleBindings=[]) {
      return this.transaction(()=>{
        this.replaceRoleExtensions(replacements,roleBindings);
        const keys=replacements.map(item=>`${item.kind}:${item.previousId}`);
        if(new Set(keys).size!==keys.length || replacements.some(item=>!['plugin','mcp'].includes(item.kind) || !item.id || !item.previousId || item.id===item.previousId || this.isExtensionRemoved(item.kind,item.previousId) || this.isExtensionRemoved(item.kind,item.id)))throw new Error('扩展配置已变化，请重新导入');
        const users=state.agents.filter(item=>item.status!=="deleted" && replacements.some(next=>item.runtime?.extensionSelection?.[next.kind==='plugin'?'pluginIds':'mcpIds']?.includes(next.previousId)));
        if(bindings.length!==users.length || new Set(bindings.map(item=>item.agentId)).size!==bindings.length || users.some(item=>!bindings.some(binding=>binding.agentId===item.id && JSON.stringify(binding.previousRuntime)===JSON.stringify(item.runtime))))throw new Error('员工配置已变化，本次导入未应用');
        for(const binding of bindings)this.updateAgent(binding.agentId,{runtime:binding.runtime});
        for(const item of replacements)this.removeExtension({kind:item.kind,id:item.previousId,name:item.name});
        const employees=users.map(({id,name})=>({id,name}));
        if(replacements.length)addEvent({type:'configuration.extensions_imported',actor:humanMember,message:'重复导入已覆盖当前扩展并更新员工选择，冻结历史保持不变',data:{replacements,employees}});
        return {replacements,employees,historyRetained:true};
      });
    },
    replaceMcpExtension(previousId,replacement,bindings,roleBindings=[]) {
      return this.transaction(()=>{
        this.replaceRoleExtensions([{kind:'mcp',previousId,id:replacement.id}],roleBindings);
        if(this.isExtensionRemoved('mcp',previousId) || !replacement?.id || replacement.id===previousId)throw new Error('MCP 已变化，请刷新后重新编辑');
        const users=state.agents.filter(item=>item.status!=="deleted" && item.runtime?.extensionSelection?.mcpIds?.includes(previousId));
        if(bindings.length!==users.length || users.some(item=>!bindings.some(binding=>binding.agentId===item.id && JSON.stringify(binding.previousRuntime)===JSON.stringify(item.runtime))))throw new Error('员工配置已变化，请刷新后重新编辑 MCP');
        for(const binding of bindings)this.updateAgent(binding.agentId,{runtime:binding.runtime});
        this.removeExtension({kind:'mcp',id:previousId,name:replacement.name});
        const employees=users.map(({id,name})=>({id,name}));
        addEvent({type:'configuration.mcp_updated',actor:humanMember,message:'人类编辑了 MCP；当前员工使用新版本，冻结历史保持不变',data:{previousId,id:replacement.id,name:replacement.name,employees}});
        return {...replacement,previousId,employees,historyRetained:true};
      });
    },
    removeExtension({ kind, id: extensionId, name }, actor=humanMember) {
      if (!["plugin", "mcp"].includes(kind) || typeof extensionId !== "string" || !extensionId) throw new Error("扩展标识无效");
      if (this.isExtensionRemoved(kind, extensionId)) throw new Error("此插件或 MCP 已删除");
      const key = kind === "plugin" ? "pluginIds" : "mcpIds";
      const users = state.agents.filter(item => item.runtime?.extensionSelection?.[key]?.includes(extensionId));
      const roles=state.roles.filter(item=>item.extensionSelection?.[key]?.includes(extensionId));
      const affected=state.agents.filter(item=>users.includes(item) || item.roleIds.some(id=>roles.some(role=>role.id===id)));
      const entry = { kind, id: extensionId, name: text(name, "扩展名称"), removedAt: now() };
      return this.transaction(() => {
        for(const role of state.roles.filter(item=>item.extensionSelection?.[key]?.includes(extensionId))) {
          role.extensionSelection[key]=role.extensionSelection[key].filter(id=>id!==extensionId);
          for(const [provider,binding] of Object.entries(role.extensionBindings || {}))role.extensionBindings[provider]=runtimeWithManifest({...binding,provider},binding.extensionManifest.filter(ref=>ref.id!==extensionId));
        }
        for (const employee of users) {
          const previous = employee.runtime;
          const manifest = previous.extensionManifest.filter(ref => !(ref.kind === kind && ref.id === extensionId));
          const plugins = manifest.filter(ref => ref.kind === 'plugin');
          employee.runtime = runtime({...previous,
            extensionSelection:{...previous.extensionSelection,[key]:previous.extensionSelection[key].filter(id=>id!==extensionId)},
            extensionManifest:manifest,
            skillPaths:plugins.flatMap(ref=>ref.skills.map(path=>resolve(dirname(dirname(ref.path)),path))),
            pluginPaths:previous.provider==='claude-code'?plugins.map(ref=>dirname(dirname(ref.path))):[],
            mcpConfigPaths:manifest.filter(ref=>ref.kind==='mcp').map(ref=>ref.path),pluginSources:[]});
          employee.runtime.profileId = previous.profileId;
        }
        state.extensionRemovals.push(entry);
        const catalogEntry = state.extensionCatalog.find(item=>item.id===extensionId && item.kind===kind);
        if (catalogEntry) catalogEntry.deletedAt = entry.removedAt;
        const employees = affected.map(({id,name})=>({id,name}));
        addEvent({ type: "configuration.extension_deleted", actor, message: actor.type==='system'?'插件更新退役了原版本':`人类删除了已安装的${kind === "plugin" ? "插件" : "MCP"}`, data: {...entry,employees} });
        return { deleted: true, id: extensionId, kind, name: entry.name, employees, roles:roles.map(({id,name})=>({id,name})), historyRetained: true };
      });
    },
    deleteAgent(agentId) {
      const current = currentEmployee(agentId);
      if (!current) throw new Error("数字员工不存在或已删除");
      return this.transaction(() => {
        this.detachCommunicationMember(agentId);
        current.status = "deleted"; current.deletedAt = now();
        for (const team of state.teams) { team.memberAgentIds = teamMembers(team).filter(value => value !== agentId); delete team.managerAgentId; }
        addEvent({ type: "configuration.agent_deleted", actor: humanMember, message: "人类删除了数字员工；在途任务继续使用冻结成员，历史发言保留", data: { agentId } });
        return { id: agentId, name: current.name, status: current.status, deletedAt: current.deletedAt, historyRetained: true };
      });
    },
    listRoles: () => state.roles.map(roleView),
    getRole(roleId) { const current = getRole(roleId); if (!current) throw new Error("角色不存在"); return roleView(current); },
    createRole(input = {}) {
      const item = { id: id("role"), name: roleName(input.name), prompt: text(input.prompt, "角色提示词"), ...validateRoleExtensions(input), createdAt: now() };
      return this.transaction(() => {
        state.roles.push(item);
        addEvent({ type: "configuration.role_created", actor: humanMember, message: `人类创建了角色「${item.name}」`, data: { roleId: item.id } });
        return roleView(item);
      });
    },
    updateRole(roleId, input = {}) {
      const current = getRole(roleId);
      if (!current) throw new Error("角色不存在");
      if (input.name === undefined && input.prompt === undefined && input.extensionSelection === undefined) throw new Error("角色更新至少提供名称、提示词或扩展选择");
      return this.transaction(() => {
        if (input.name !== undefined) current.name = roleName(input.name);
        if (input.prompt !== undefined) current.prompt = text(input.prompt, "角色提示词");
        if (input.extensionSelection !== undefined) Object.assign(current,validateRoleExtensions(input));
        for(const employee of state.agents.filter(item=>item.status!=='deleted' && item.roleIds.includes(roleId)))effectiveRuntime(employee);
        addEvent({ type: "configuration.role_updated", actor: humanMember, message: `人类更新了角色「${current.name}」；新任务与后续沟通投递使用新提示词，冻结历史不变`, data: { roleId } });
        return roleView(current);
      });
    },
    deleteRole(roleId) {
      const current = getRole(roleId);
      if (!current) throw new Error("角色不存在");
      const users = state.agents.filter(item => item.status !== "deleted" && item.roleIds.includes(roleId));
      if (users.length) throw new Error(`角色仍被数字员工「${users.map(item => item.name).join("、")}」绑定，请先在员工中解除绑定后再删除`);
      return this.transaction(() => {
        state.roles = state.roles.filter(item => item.id !== roleId);
        addEvent({ type: "configuration.role_deleted", actor: humanMember, message: `人类删除了未被绑定的角色「${current.name}」`, data: { roleId, name: current.name } });
        return roleView(current);
      });
    },
    deleteTeam(teamId) {
      const current = getTeam(teamId);
      if (!current) throw new Error("团队不存在");
      return this.transaction(() => {
        this.detachCommunicationTeam(teamId);
        state.teams = state.teams.filter(item => item.id !== teamId);
        addEvent({ type: "configuration.team_deleted", actor: humanMember, message: "人类删除了团队；任务与群聊成员保持独立", data: { teamId } });
        return { id: teamId, name: current.name, historyRetained: true };
      });
    },
    createTeam(input = {}) {
      if (input.status !== undefined && !["active", "inactive"].includes(input.status)) throw new Error("团队状态无效");
      const members = validateTeam(input);
      const item = { id: id("team"), name: text(input.name, "团队名称"), mission: input.mission?.trim() || "", ...members, status: input.status ?? "active", createdAt: now() };
      state.teams.push(item); save(); return clone(item);
    },
    updateTeam(teamId, input = {}) {
      const current = getTeam(teamId); if (!current) throw new Error("团队不存在");
      if (Object.hasOwn(input, "managerAgentId")) throw new Error("团队不再指定项目经理，请使用 memberAgentIds");
      const next = { ...current, ...input }; delete next.managerAgentId;
      const members = validateTeam({ ...next, memberAgentIds: input.memberAgentIds === undefined ? teamMembers(current) : input.memberAgentIds });
      if (next.status !== undefined && !["active", "inactive"].includes(next.status)) throw new Error("团队状态无效");
      const name = text(next.name, "团队名称");
      return this.transaction(() => {
        this.detachCommunicationTeam(teamId);
        Object.assign(current, members, { name, mission: next.mission, status: next.status }); delete current.managerAgentId;
        save(); return this.listTeams().find(item => item.id === teamId);
      });
    },
    buildTask(input = {}, previous = null) {
      if (Object.hasOwn(input, "teamId")) throw new Error("任务不再绑定团队，请将团队员工加入 memberAgentIds");
      if (input.repositorySources !== undefined) throw new Error("不再接受仓库绑定，请将仓库说明写入提示词或任务内容");
      const teamIds = input.teamIds === undefined ? [] : input.teamIds;
      if (!Array.isArray(teamIds) || teamIds.some(value => typeof value !== "string") || new Set(teamIds).size !== teamIds.length) throw new Error("teamIds 必须是不重复的团队 ID 数组");
      if (Object.hasOwn(input, "priority")) throw new Error("priority 已废弃，任务不再使用优先级");
      if ((input.kind !== undefined && input.kind !== "manual") || ["automationId", "automationTriggerId"].some(key => Object.hasOwn(input, key))) throw new Error("任务来源只能由自动化调度设置");
      const selectedTeams = teamIds.map(teamId => { const team = getTeam(teamId); if (!team || team.status !== "active") throw new Error("请选择存在且可用的团队"); return team; });
      const explicitMembers = memberIds(input.memberAgentIds === undefined ? [] : input.memberAgentIds, { active: true, empty: true });
      const selectedIds = memberIds([...new Set([...explicitMembers, ...selectedTeams.flatMap(team => teamMembers(team).filter(agentId => currentEmployee(agentId)?.status === "active"))])], { active: true }), members = selectedIds.map(getAgent);
      const managerAgentId = input.managerAgentId;
      if (typeof managerAgentId !== 'string' || !selectedIds.includes(managerAgentId)) throw new Error('请选择所选员工中的一位作为任务经理（managerAgentId）');
      if (input.workflowTemplateId != null && typeof input.workflowTemplateId !== "string") throw new Error("工作流 ID 必须是字符串或 null");
      const templateId = input.workflowTemplateId?.trim() || null;
      const template = templateId ? journal.get("workflowTemplates", templateId) : { id: null, name: "默认协作", description: "按任务目标和成员能力协作，由经理推进交接并提交验收。", nodes: [{ id: "delivery", title: "完成任务", staffingGuidance: "经理根据任务目标和成员能力安排执行，成员完成后明确交接；需要更多工作时继续协调，交付后提交验收。", deliverable: "完成用户要求，如实说明交付结果与尚未解决的问题。", artifactPaths: [], dependsOn: [], handoffFrom: [] }] };
      if (!template) throw new Error("工作流不存在");
      assertWorkflowBranches(template);
      const workspaceRoot = this.getWorkspaceSettings().workspaceRoot, taskId = previous?.id || "task_" + randomUUID();
      if (workspaceRoot && input.workspacePath !== undefined) throw new Error("工作目录由系统自动分配，不能为任务指定");
      const workspacePath = previous?.workspacePath || (workspaceRoot ? resolve(workspaceRoot, "tasks", taskId) : text(input.workspacePath, "任务工作目录"));
      if (!workspaceRoot && (!isAbsolute(workspacePath) || !statSync(resolve(workspacePath)).isDirectory())) throw new Error("任务工作目录必须是存在的绝对路径");
      const memberSnapshots = members.filter(member => member.id !== managerAgentId).map(member => withRoleSnapshot(employeeConfiguration(member)));
      const managerSnapshot = withRoleSnapshot(employeeConfiguration(getAgent(managerAgentId)));
      const repositories = { repositorySources: [], repositoryBindings: {} }, effectiveTemplate = clone(template);
      effectiveTemplate.nodes.forEach(node => { node.staffingGuidance ||= node.ownerRole ? `适合由熟悉${node.ownerRole}相关工作的成员承担；请结合成员提示词和能力判断。` : `选择能够完成「${node.title}」交付的成员。`; node.repositoryPath = null; });
      const nodeAssignments = input.nodeAssignments ? assignments({ memberAgentIds: selectedIds.filter(value => value !== managerAgentId) }, effectiveTemplate, input.nodeAssignments) : {};
      const item = { id: taskId, ...(previous?.access ? {access:clone(previous.access)} : {}), workspaceManaged: previous ? previous.workspaceManaged : Boolean(workspaceRoot), repositoryMode: "workspace", ...repositories, memberAgentIds: selectedIds, memberSnapshots, managerSnapshot, title: text(input.title, "任务标题"), objective: text(input.objective, "任务目标"), workspacePath: resolve(workspacePath), kind: "manual", workflowTemplateId: template.id, workflowSnapshot: effectiveTemplate, nodeAssignments, deliveryAuthorization: null, managerAgentId, managerRuntime: runtime(input.managerRuntime || managerSnapshot.runtime), status: "backlog", archivedAt: null, acceptanceCriteria: taskAcceptanceCriteria(input.acceptanceCriteria), createdAt: previous?.createdAt || now(), updatedAt: now() };
      return item;
    },
    workspaceRequest(user, key, scope, input, command) {
      if(key===undefined)return {value:command(),replayed:false};
      if(typeof key!=='string'||!/^[a-zA-Z0-9_-]{8,100}$/.test(key))throw Error('无效的请求标识');
      const id='evt_workspace_'+createHash('sha256').update(user.id+'\n'+key).digest('hex');
      const fingerprint=createHash('sha256').update(JSON.stringify([scope,input])).digest('hex');
      const previous=journal.get('events',id);
      if(previous){
        if(previous.data.fingerprint!==fingerprint)throw Error('请求标识已用于另一项操作');
        return {value:clone(previous.data.receipt),replayed:true};
      }
      return this.transaction(()=>{
        const value=command();
        state.events.push({id,type:'workspace.command',runId:null,actor:{type:'human',id:user.id,name:user.name},
          timestamp:now(),message:scope,data:{fingerprint,receipt:clone(value)}});
        return {value,replayed:false};
      });
    },
    updateWorkspaceAccess(kind, id, access) {
      const collection = {task:'tasks',automation:'automations',chat:'communicationConversations'}[kind];
      const item = collection && journal.get(collection,id);
      if(!item) throw Error("资源不存在");
      item.access = clone(access);
      save();
    },
    workspaceAutomationAttention() {
      return state.tasks.filter(t=>t.automationId && !t.archivedAt && ['failed','paused','blocked','awaiting_human'].includes(t.status)).map(taskReadModel);
    },
    workspaceRetry(runId) {
      const nodeId=failedBusinessTraces(runId).at(-1)?.workflowNodeId;
      return nodeId?this.retryFailedNode(runId,nodeId):this.retryFailedOrchestration(runId);
    },
    workspaceAutomations() { return state.automations.map(item=>this.getAutomation(item.id)); },
    createTask(input = {}, access = null) { const item = this.buildTask(input); if(access)item.access=clone(access); state.tasks.push(item); save(); return clone(item); },
    updateTask(taskId, input = {}) {
      const current = getTask(taskId);
      if (!current) throw new Error('任务不存在');
      if (current.kind !== 'manual' || current.status !== 'backlog' || current.archivedAt || taskRuns(taskId).length) throw new Error('只有尚未启动的普通任务草稿可以编辑');
      const fields = ['title','objective','acceptanceCriteria','memberAgentIds','teamIds','managerAgentId','workflowTemplateId'];
      if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length || Object.keys(input).some(key=>!fields.includes(key))) throw new Error('草稿编辑仅接受标题、目标、验收标准、成员、团队、经理和工作流字段，且至少提交一项');
      const next = Object.fromEntries(fields.filter(key=>key!=='teamIds').map(key=>[key,current[key]]));
      // Providing either selector replaces the selection; teams remain only an
      // input convenience and are never retained as a live Task binding.
      if (Object.hasOwn(input,'memberAgentIds') || Object.hasOwn(input,'teamIds')) next.memberAgentIds = [];
      const candidate = this.buildTask({...next,...input},current);
      return this.transaction(() => { Object.assign(current,candidate); save(); return taskReadModel(current); });
    },
    setTaskPinned(taskId, pinned) {
      const task = getTask(taskId);
      if (!task || task.kind === 'automation' || task.archivedAt) throw Error("只能置顶任务中心的任务");
      if (Boolean(task.pinnedAt) !== pinned) {
        task.pinnedAt = pinned ? now() : null;
        save();
      }
      return taskReadModel(task);
    },
    archiveTask(taskId) { const current = getTask(taskId); if (!current) throw new Error("任务不存在"); if (current.status !== "done") throw new Error("只有已完成任务可以归档"); if (current.archivedAt) throw new Error("任务已经归档"); if (journal.select("runs", "taskId", taskId).some(run => !this.canCompleteRun(run.id))) throw new Error("仍有未结束协作，不能归档"); current.pinnedAt = null; current.archivedAt = now(); current.updatedAt = current.archivedAt; const latestRun = taskRuns(taskId)[0]; addEvent({ type: "task.archived", runId: latestRun?.id || null, message: `任务「${current.title}」已归档，交付记录仍可查看。`, data: { taskId, archivedAt: current.archivedAt } }); save(); return taskReadModel(current); },
    unarchiveTask(taskId) { const current = getTask(taskId); if (!current) throw new Error("任务不存在"); if (!current.archivedAt) throw new Error("任务尚未归档"); current.archivedAt = null; current.updatedAt = now(); const latestRun = taskRuns(taskId)[0]; addEvent({ type: "task.unarchived", runId: latestRun?.id || null, message: `任务「${current.title}」已恢复至任务中心。`, data: { taskId } }); save(); return taskReadModel(current); },
    createRun(taskId) {
      const currentTask = getTask(taskId);
      if (!currentTask || currentTask.status !== "backlog") throw new Error("Task 不能启动新的 Run");
      const sourceManager = currentTask.managerSnapshot;
      if (!sourceManager?.id || sourceManager.id !== currentTask.managerAgentId || !Array.isArray(currentTask.memberSnapshots)) throw new Error("任务缺少冻结成员或负责经理，请重新创建任务");
      const frozen = [sourceManager, ...currentTask.memberSnapshots];
      if (frozen.some(employee => getAgent(employee.id)?.status === "deleted")) throw new Error("任务尚未开始且有成员已删除，请重新选择成员创建任务");
      // Check the Runtime each member will actually use: a reconfigured employee is followed.
      for (const employee of currentTask.memberSnapshots) assertRuntimeEnabled(followedRuntime(employee.id, employee.runtime));
      assertRuntimeEnabled(followedRuntime(sourceManager.id, sourceManager.runtime, currentTask.managerRuntime));
      const manager = { ...withRoleSnapshot(clone(sourceManager)), id: id("manager"), sourceAgentId: sourceManager.id, runtime: clone(currentTask.managerRuntime) };
      const participants = [...currentTask.memberSnapshots.map(item => ({ ...withRoleSnapshot(clone(item)), type: "agent" })), { ...manager, type: "agent" }, ...(currentTask.kind === "automation" ? [] : [clone(humanMember)])];
      const runId = id("run"), item = { id: runId, workspacePath: currentTask.workspaceManaged ? resolve(currentTask.workspacePath, runId) : currentTask.workspacePath, taskId, manager, participants, status: "running", currentFocus: null, waitingConversationId: null, waitingNodeId: null, waitingAgentId: null, pendingMessageIds: [], startedAt: now(), completedAt: null, failure: null, summary: null, deliveryReview: null };
      state.runs.push(item); currentTask.status = "running"; save(); return clone(item);
    },
    updateRun(runId, patch = {}) { if (patch.status === "completed") throw new Error("完成必须由人类确认"); const current = getRun(runId); if (!current) throw new Error("Run 不存在"); if (patch.status === "awaiting_human" && getTask(current.taskId).kind === "automation") throw new Error("自动化不等待人类澄清"); if (patch.status && patch.status !== current.status && !runTransitions[current.status]?.includes(patch.status)) throw new Error(`Run 不能从 ${current.status} 变更为 ${patch.status}`); Object.assign(current, clone(patch)); save(); return clone(current); }, setTaskStatus(taskId, status) { if (status === "done") throw new Error("完成必须由人类确认"); const current = getTask(taskId); if (!current || (status !== current.status && !taskTransitions[current.status]?.includes(status))) throw new Error("Task 状态变更不合法"); current.status = status; current.updatedAt = now(); save(); return clone(current); },
    getRunRecoveryPlan(runId) {
      const current = getRun(runId);
      const empty = { shouldExecute: false, interruptedTraceIds: [], recoveredDispatchIds: [] };
      if (!current || getTask(current.taskId).archivedAt) return empty;
      const deliveries = journal.select("dispatches", "runId", runId);
      const pending = deliveries.filter((item) => ["queued", "claimed"].includes(item.status));
      const inquiryPending = pending.some((item) => item.interactionOnly);
      const inquiryReady = pending.some((item) => item.interactionOnly && (item.status === "claimed" || !item.nextRetryAt || Date.parse(item.nextRetryAt) <= Date.now()));
      const businessActive = ["planning", "running", "review"].includes(current.status);
      // A waiting human question is not work. Legacy agent consultations still
      // need initializeDispatches to materialize their recorded recipient.
      const waitingWork = current.status === "awaiting_human" && !this.hasPendingHumanQuestion(runId) && (pending.length > 0 || (!deliveries.length && current.waitingAgentId));
      const recoverBusiness = businessActive || ["awaiting_human", "paused", "failed"].includes(current.status);
      const recoverableDispatches = deliveries.filter((item) => item.status === "claimed" && (recoverBusiness || item.interactionOnly));
      return {
        shouldExecute: current.status !== "failed" && !this.hasPendingHumanQuestion(runId) && Boolean(businessActive || waitingWork || inquiryReady),
        interruptedTraceIds: journal.select("traces", "runId", runId).filter(trace => trace.status === "running" && (recoverBusiness || (inquiryPending && deliveries.some((item) => item.interactionOnly && item.traceIds.includes(trace.id))))).map((trace) => trace.id),
        recoveredDispatchIds: recoverableDispatches.map((item) => item.id),
      };
    },
    recoverInterruptedRun(runId, reason = "Baton 服务重启，未完成的本机执行已中断") {
      const plan = this.getRunRecoveryPlan(runId), current = getRun(runId);
      if (!plan.interruptedTraceIds.length && !plan.recoveredDispatchIds.length) return { run: clone(current), ...plan };
      return this.transaction(() => {
        for (const dispatchId of plan.recoveredDispatchIds) {
          const delivery = journal.get("dispatches", dispatchId);
          delivery.status = "queued"; delivery.nextRetryAt = null; delivery.updatedAt = now();
        }
        for (const traceId of plan.interruptedTraceIds) this.completeTrace(traceId, { status: "failed", error: reason });
        addEvent({ type: "run.recovered", runId, message: current.status === "paused" ? "服务重启后已回收中断执行；任务保持暂停，仅独立答疑可以继续。" : "服务重启后已回收中断执行，保留历史 Trace 并重新排队未完成投递。", data: { interruptedTraceIds: plan.interruptedTraceIds, recoveredDispatchIds: plan.recoveredDispatchIds, status: current.status } });
        return { run: clone(current), ...plan };
      });
    },
    failRun(runId, reason, phase = "workspace_preparation") {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || !["planning", "running", "review", "awaiting_human", "failed"].includes(current.status)) throw new Error("只有活跃 Run 可以标记为失败");
        if (phase !== 'runtime' && (journal.select("traces", "runId", runId).some(trace => trace.status === "running") || journal.select("dispatches", "runId", runId).some(item => item.status === "claimed"))) throw new Error("存在活跃执行，不能标记 Run 失败");
        const firstFailure = current.status !== "failed";
        current.status = "failed"; current.completedAt = now(); current.failure = { phase, message: text(reason, "失败原因") };
        task.status = "blocked"; task.updatedAt = now();
        const event = addEvent({ type: "run.failed", runId, message: current.failure.message, data: { phase } });
        if (firstFailure) {
          beginWait(runId,current.status,current.completedAt);
          notify({id:event.id,type:event.type,runId,taskId:task.id,title:task.title});
        }
        return clone(current);
      });
    },
    retryFailedNode(runId, nodeId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt || current.status !== "failed") throw new Error("只能恢复未归档的失败 Run");
        this.assertAutomationRunAvailable(runId);
        if (current.failure?.phase === "workspace_baseline_missing") throw new Error("工作目录基线缺失，旧 Run 不能安全重试；请核对文件并在干净工作区新建 Task/Run");
        assertNode(current, nodeId);
        const failures = failedBusinessTraces(runId), failedNodeIds = new Set(failures.map((trace) => trace.workflowNodeId));
        if (!failedNodeIds.has(nodeId)) throw new Error("所选职责没有可恢复的失败 Trace");
        const traceIds = failures.map((trace) => trace.id);
        return resumeFailedRun(current, task, nodeId, `manual-node-retry:${randomUUID()}`, {
          type: "run.retry_requested",
          message: `人类请求原员工继续「${nodeId}」的失败投递；原会话与历史 Trace 已保留。`,
          data: { workflowNodeId: nodeId, failedTraceIds: traceIds }
        }, this.enqueueDispatch.bind(this));
      });
    },
    retryFailedOrchestration(runId) {
      return this.transaction(() => {
        const current = getRun(runId), task = getTask(current?.taskId);
        if (!current || !task || task.archivedAt || current.status !== "failed") throw new Error("只能恢复未归档的失败 Run");
        this.assertAutomationRunAvailable(runId);
        if (current.failure?.phase === "workspace_baseline_missing") throw new Error("工作目录基线缺失，旧 Run 不能安全重试；请核对文件并在干净工作区新建 Task/Run");
        const businessFailures = failedBusinessTraces(runId);
        if (businessFailures.length) throw new Error("存在失败的业务职责，请从该职责的恢复操作重新开始");
        const failures = recoverableFailedTraces(runId);
        const failedTraceIds = failures.map(trace => trace.id);
        const nodeId = failures.at(-1)?.workflowNodeId || current.currentFocus?.nodeId || task.workflowSnapshot.nodes[0].id;
        assertNode(current, nodeId);
        return resumeFailedRun(current, task, nodeId, `manual-orchestration-retry:${randomUUID()}`, {
          type: "run.orchestration_retry_requested",
          message: "人类请求重新准备运行环境，继续原失败投递或待执行队列。",
          data: { failedTraceIds }
        }, this.enqueueDispatch.bind(this));
      });
    },
    pauseRun(runId, reason = "用户暂停") { const current = getRun(runId), task = getTask(current?.taskId); if (!current || !["planning", "running", "awaiting_human", "review"].includes(current.status)) throw new Error("只有活跃 Run 可以暂停"); current.pausedFromStatus = current.status; current.status = "paused"; task.status = "paused"; task.updatedAt = now(); addEvent({ type: "run.paused", runId, message: "Run 已暂停；当前本机角色执行已停止，历史 Trace 与产物保留。", data: { reason } }); save(); return clone(current); },
    // Explicit resume releases delayed business deliveries with a fresh allowance.
    resumeRun(runId) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (!current || current.status !== "paused") throw new Error("只有已暂停 Run 可以继续");
      this.assertAutomationRunAvailable(runId);
      const restoredStatus = this.hasPendingHumanQuestion(runId) ? "awaiting_human" : ["awaiting_human", "review"].includes(current.pausedFromStatus) ? current.pausedFromStatus : "running";
      return this.transaction(() => {
        for (const item of journal.select("dispatches", "runId", runId)) {
          if (item.interactionOnly || !item.autoRetryCount || item.status !== "queued") continue;
          item.autoRetryCount = 0; item.nextRetryAt = null; item.updatedAt = now();
        }
        current.status = restoredStatus; task.status = restoredStatus; task.updatedAt = now(); delete current.pausedFromStatus;
        if (restoredStatus === "awaiting_human") beginWait(runId,restoredStatus,task.updatedAt);
        addEvent({ type: "run.resumed", runId, message: "Run 已继续；项目经理将依据当前状态决定后续角色协作。", data: {} }); save(); return clone(current);
      });
    },
    collaborationCandidates(runId) { const current = getRun(runId); return clone(getTask(current.taskId).workflowSnapshot.nodes); }, setCurrentFocus(runId, nodeId, reason = "项目经理已选择下一次协作") { const current = getRun(runId); assertNode(current, nodeId); current.currentFocus = { nodeId, reason: text(reason, "当前工作重心说明"), updatedAt: now() }; save(); return clone(current.currentFocus); },
    createTrace(runId, input = {}) { const current = getRun(runId); assertNode(current, input.workflowNodeId); if (!runAgent(current, input.agentId)) throw new Error("Trace Agent 不属于 Run"); const item = { id: id("trace"), inputMessageId: id("input"), runId, workflowNodeId: input.workflowNodeId, agentId: input.agentId, type: input.type || "node", status: "running", startedAt: now(), endedAt: null, tracePath: `runs/${runId}/traces/`, inputArtifactIds: [], outputArtifactIds: [], promptRef: null, error: null }; state.traces.push(item); save(); return clone(item); }, completeTrace(traceId, patch = {}) { const current = getTrace(traceId); if (!current) throw new Error("Trace 不存在"); current.status = patch.status || "completed"; current.endedAt = now(); current.tracePath = patch.tracePath || `runs/${current.runId}/traces/${current.id}/events.ndjson`; current.error = patch.error || null; save(); return clone(current); },
    attachTracePrompt(traceId, reference = {}) { const current = getTrace(traceId); if (!current) throw new Error("Trace 不存在"); if (current.promptRef || reference.storagePath !== `runs/${current.runId}/traces/${current.id}/prompt-snapshot.json` || !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("提示词快照关联无效"); current.promptRef = { storagePath: reference.storagePath, bytes: reference.bytes, sha256: reference.sha256 }; save(); return clone(current); },
    getTracePromptReference(runId, traceId) { const trace = getTrace(traceId); const reference = trace?.promptRef; if (!getRun(runId) || !trace || trace.runId !== runId || !reference) throw new Error("提示词快照不存在或当时未保存"); if (reference.storagePath !== `runs/${runId}/traces/${trace.id}/prompt-snapshot.json` || !/^[0-9a-f]{64}$/.test(reference.sha256 || "") || !Number.isInteger(reference.bytes) || reference.bytes < 1 || reference.bytes > 300000) throw new Error("提示词快照关联无效"); return clone(reference); },
    acceptNodeResult(runId, nodeId, traceId, output, inputs = []) {
      if (["defects", "resolvesDefectIds", "verifiedDefectIds"].some(key => Object.hasOwn(output, key))) throw new Error("已移除独立问题清单字段；请在 summary 中说明问题与处理结果，并通过 handoff 或 consultation 交接");
      const current = getRun(runId), currentTrace = getTrace(traceId);
      assertNode(current, nodeId);
      if (!currentTrace || currentTrace.runId !== runId || currentTrace.workflowNodeId !== nodeId || currentTrace.status !== "running") throw new Error("Trace 不属于当前节点或不可验收");
      for (const input of inputs) {
        const item = { id: id("artifact"), runId, taskId: current.taskId, traceId, ownerAgentId: currentTrace.agentId, name: input.name, category: input.name.startsWith("repos/") ? "code" : "document", mediaType: input.mediaType || "application/octet-stream", storagePath: input.storagePath, sourcePath: input.sourcePath || null, sha256: input.sha256, bytes: input.bytes, deleted: Boolean(input.deleted), version: journal.select("artifacts", "runId", runId).filter(artifact => artifact.name === input.name).length + 1, createdAt: now() };
        state.artifacts.push(item); currentTrace.outputArtifactIds.push(item.id);
      }
      for (const input of (Array.isArray(output.decisions) ? output.decisions : [])) if (input?.summary) state.decisions.push({ id: id("decision"), runId, traceId, summary: input.summary, impact: input.impact || "clarification", affectedNodeIds: input.affectedNodeIds || [], rationale: input.rationale || "", status: "confirmed", createdAt: now(), confirmedAt: now() });
      save();
      return clone(currentTrace);
    }, failNode(runId, nodeId, traceId, error) { const current = getRun(runId); assertNode(current, nodeId); this.completeTrace(traceId, { status: "failed", error }); save(); },
    addMessage(input = {}) { const current = getRun(input.runId); if (!current) throw new Error("Run 不存在"); if (getTask(current.taskId).kind === "automation" && (input.recipientHuman || input.sender?.type === "human" || !input.sender)) throw new Error("自动化只允许员工与经理之间沟通"); const recipient = input.recipientHuman ? { type: "human", id: "human_operator", name: "你" } : input.recipientAgentId ? runAgent(current, input.recipientAgentId) : { type: "team", id: "team", name: "全体团队" }; if (!recipient) throw new Error("消息接收者不属于当前 Run");
        const ids = input.attachmentIds ?? [];
        if (!Array.isArray(ids) || ids.length > 10 || new Set(ids).size !== ids.length || ids.some(id => typeof id !== 'string')) throw new Error('每条消息最多 10 个不重复的附件');
        if (ids.length && input.sender && input.sender.type !== 'human') throw new Error('只有人类上传消息可以绑定附件');
        const attachments = ids.map(id => this.getRunAttachment(current.id, id));
        const content = attachments.length && (input.content === undefined || input.content === '') ? '' : text(input.content, '消息内容');
        const item = { id: id("message"), runId: current.id, conversationId: input.conversationId || `conversation_${current.id}_${input.workflowNodeId || "general"}`, workflowNodeId: input.workflowNodeId || null, sender: input.sender || { type: "human", id: "human_operator", name: "你" }, recipient: { type: recipient.type || "agent", id: recipient.id, name: recipient.name }, traceId: input.traceId || null, startMessageId: input.traceId ? getTrace(input.traceId)?.inputMessageId || null : null, replyToMessageId: input.replyToMessageId || null, questionType: input.questionType || null, routingReason: input.routingReason || null, consideredMemberIds: input.consideredMemberIds || [], kind: input.kind || "instruction", content, ...(attachments.length ? {attachments} : {}), createdAt: now() }; state.messages.push(item); addEvent({ type: "message.sent", runId: current.id, actor: item.sender, message: item.content || `发送了 ${attachments.length} 个附件`, data: { messageId: item.id, conversationId: item.conversationId, workflowNodeId: item.workflowNodeId } }); return clone(item); }, waitForHuman(runId, nodeId, conversationId) { const current = getRun(runId); if (getTask(current.taskId).kind === "automation") throw new Error("自动化不等待人类澄清"); current.waitingNodeId = nodeId; current.waitingAgentId = null; current.waitingConversationId = conversationId; current.currentFocus = { nodeId, reason: "等待人类澄清", updatedAt: now() }; current.status = "awaiting_human"; getTask(current.taskId).status = "awaiting_human"; save(); }, resumeHuman(runId, messageId) { const current = getRun(runId), message = journal.get("messages", messageId); if (!current?.waitingNodeId || !message || message.conversationId !== current.waitingConversationId) throw new Error("当前 Run 没有匹配的人类澄清"); current.waitingNodeId = null; current.waitingAgentId = null; current.waitingConversationId = null; current.status = "running"; getTask(current.taskId).status = "running"; save(); return clone(current); }, waitForAgent(runId, nodeId, agentId, conversationId) { const current = getRun(runId); if (!runAgent(current, agentId)) throw new Error("被咨询数字员工不属于当前 Run"); current.waitingNodeId = nodeId; current.waitingAgentId = agentId; current.waitingConversationId = conversationId; current.currentFocus = { nodeId, reason: "等待角色协作答复", updatedAt: now() }; save(); }, resumeAgent(runId, conversationId) { const current = getRun(runId); if (!current?.waitingNodeId || !current.waitingAgentId || current.waitingConversationId !== conversationId) throw new Error("当前 Run 没有匹配的角色协作"); current.waitingNodeId = null; current.waitingAgentId = null; current.waitingConversationId = null; save(); return clone(current); },
    requestReplan(runId, messageId) { const current = getRun(runId); current.pendingMessageIds.push(messageId); save(); }, pendingMessages(runId) { const current = getRun(runId); return clone((current?.pendingMessageIds || []).map(id=>journal.get("messages",id)).filter(Boolean).sort((a,b)=>journal.entry("messages",a.id).position-journal.entry("messages",b.id).position)); }, consumePendingMessages(runId) { getRun(runId).pendingMessageIds = []; save(); }, noteReassessment(runId, nodeIds, reason = "项目经理确认变更影响") { const current = getRun(runId); for (const nodeId of nodeIds) assertNode(current, nodeId); addEvent({ type: "run.reassessment_requested", runId, message: reason, data: { nodeIds } }); save(); return clone(current); },
    cancelRun(runId, reason) {
      const current = getRun(runId), task = getTask(current?.taskId);
      if (!current || !task || !["planning", "running", "awaiting_human", "review", "awaiting_acceptance", "paused", "failed"].includes(current.status)) return clone(current);
      const cancelledAt = now(), cancellationReason = text(reason, "终止原因"), cancelledDispatchIds = [];
      for (const item of journal.select("dispatches", "runId", runId).filter(item => !["done", "cancelled"].includes(item.status))) {
        item.status = "cancelled"; item.nextRetryAt = null; item.updatedAt = cancelledAt; cancelledDispatchIds.push(item.id);
      }
      current.status = "cancelled"; current.completedAt = cancelledAt; current.cancellationReason = cancellationReason;
      task.status = "cancelled"; task.updatedAt = cancelledAt;
      addEvent({ type: "run.cancelled", runId, actor: humanMember, message: "人类已终止 Run；未完成协作投递已取消，既有 Trace 与交付记录保留。", data: { reason: cancellationReason, cancelledDispatchIds } });
      save(); return clone(current);
    }
  };
}
