import { RUNTIME_EFFORT_LEVELS, RUNTIME_IDS } from "../../client/runtime-providers.mjs";
import { workflowConnections } from "../../client/workflow-description.mjs";
import { clone, id, now, text } from "./shared.mjs";
import { dirname, isAbsolute, resolve } from "node:path";

// Validate a role display name.
export const roleName = (value) => {
  const name = text(value, "角色名称");
  if (name.length > 80) throw new Error("角色名称最多 80 字符");
  return name;
};
const defaultAcceptanceCriteria = [];

// Validate criteria for a current Task write.
export function taskAcceptanceCriteria(value) {
  if (value === undefined || (Array.isArray(value) && !value.length)) return [...defaultAcceptanceCriteria];
  if (!Array.isArray(value) || value.some((criterion) => typeof criterion !== "string")) {
    throw new Error("任务验收标准必须是字符串数组");
  }
  if (value.length > 20) throw new Error("任务验收标准最多 20 条");
  return value.map((criterion, index) => {
    const normalized = criterion.trim();
    if (!normalized) throw new Error(`第 ${index + 1} 条任务验收标准不能为空`);
    if (normalized.length > 500) throw new Error(`第 ${index + 1} 条任务验收标准不能超过 500 字符`);
    return normalized;
  });
}

// Read the criteria stored on older Tasks.
export function migrateAcceptanceCriteria(value) {
  const legacy = typeof value === "string" ? [value] : Array.isArray(value) ? value : [];
  const criteria = legacy.filter((criterion) => typeof criterion === "string" && criterion.trim()).map((criterion) =>
    criterion.trim() === "交付反思" ? "项目经理交付复核" : criterion.trim()
  );
  return criteria.length ? criteria : [...defaultAcceptanceCriteria];
}

// Validate plugin catalog selections.
function pluginSources(value = []) {
  if (!Array.isArray(value) || value.length > 20) throw new Error("插件来源最多 20 个");
  return value.map((source) => {
    if (
      !source || !/^[0-9a-f-]{36}$/.test(source.catalogId) || typeof source.enabled !== "boolean" ||
      !Array.isArray(source.enabledPlugins) || source.enabledPlugins.length > 300 ||
      source.enabledPlugins.some((name) => typeof name !== "string" || !name.trim())
    ) throw new Error("插件来源绑定无效");
    return {
      catalogId: source.catalogId,
      enabled: source.enabled,
      enabledPlugins: [...new Set(source.enabledPlugins)],
    };
  });
}

// Validate selected extension versions and their frozen manifest.
export function extensionBinding(value) {
  if (value.extensionSelection === undefined) return {};
  const selection = value.extensionSelection, manifest = value.extensionManifest;
  // Current plugin-level references. Existing immutable Skill snapshots below
  // stay readable; HTTP/CLI never accept that retired write protocol.
  if (selection && !Object.hasOwn(selection, "skillIds")) {
    if (
      Object.keys(selection).some((key) => !["pluginIds", "mcpIds"].includes(key)) ||
      !Array.isArray(selection.pluginIds) || !Array.isArray(selection.mcpIds) || !Array.isArray(manifest)
    ) throw new Error("插件/MCP 绑定无效");
    const ids = [...selection.pluginIds, ...selection.mcpIds];
    if (
      new Set(ids).size !== ids.length || manifest.length !== ids.length ||
      ids.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
    ) throw new Error("插件/MCP 版本无效");
    if (
      manifest.some((ref) =>
        !["plugin", "mcp"].includes(ref.kind) ||
        !selection[ref.kind === "plugin" ? "pluginIds" : "mcpIds"].includes(ref.id) || typeof ref.name !== "string" ||
        !isAbsolute(ref.path || "") || !/^[a-f0-9]{64}$/.test(ref.sha256 || "") ||
        (ref.kind === "plugin" &&
          (!/^[a-f0-9]{64}$/.test(ref.treeSha256 || "") || !Array.isArray(ref.skills) ||
            ref.skills.some((path) => typeof path !== "string" || isAbsolute(path) || path.split("/").includes(".."))))
      ) || new Set(manifest.map((ref) => ref.id)).size !== ids.length
    ) throw new Error("插件/MCP 引用无效");
    const plugins = manifest.filter((ref) => ref.kind === "plugin");
    for (const ref of manifest) {
      if (ref.adapterVersion !== undefined && ![1, 2, 3].includes(ref.adapterVersion)) {
        throw new Error("插件执行计划版本无效");
      }
      if (
        [2, 3].includes(ref.adapterVersion) &&
        (ref.kind !== "plugin" || ref.planTarget !== (value.provider || "claude-code") ||
          !["claude-code", "codex"].includes(ref.sourceDialect) || !/^[a-f0-9]{64}$/.test(ref.planSha256 || ""))
      ) throw new Error("插件冻结执行计划无效");
      if (
        (ref.sourceRoot !== undefined || ref.sourceSha256 !== undefined) &&
        (ref.kind !== "plugin" || !isAbsolute(ref.sourceRoot || "") || !/^[a-f0-9]{64}$/.test(ref.sourceSha256 || ""))
      ) throw new Error("插件原始源引用无效");
      if (ref.mcpAdapterVersion !== undefined && (ref.kind !== "mcp" || ref.mcpAdapterVersion !== 2)) {
        throw new Error("MCP 执行适配版本无效");
      }
    }
    if (
      value.pluginSources?.length || JSON.stringify(value.skillPaths || []) !== JSON.stringify(plugins.flatMap((ref) =>
          ref.skills.map((path) =>
            resolve(dirname(dirname(ref.path)), path)
          )
        )) ||
      JSON.stringify(value.pluginPaths || []) !== JSON.stringify(
          (value.provider || "claude-code") === "claude-code" ? plugins.map((ref) => dirname(dirname(ref.path))) : [],
        ) ||
      JSON.stringify(value.mcpConfigPaths || []) !==
        JSON.stringify(manifest.filter((ref) => ref.kind === "mcp").map((ref) => ref.path))
    ) throw new Error("市场模式只能使用所选插件/MCP");
    return { extensionSelection: clone(selection), extensionManifest: clone(manifest) };
  }
  if (
    !selection || !Array.isArray(selection.skillIds) || !Array.isArray(selection.mcpIds) || !Array.isArray(manifest)
  ) throw new Error("市场扩展绑定无效");
  const ids = [...selection.skillIds, ...selection.mcpIds];
  if (
    ids.length > 60 || new Set(ids).size !== ids.length || manifest.length !== ids.length ||
    ids.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
  ) throw new Error("市场扩展版本无效");
  if (
    manifest.some((ref) =>
      !ids.includes(ref.id) || !["skill", "mcp"].includes(ref.kind) ||
      !selection[ref.kind === "skill" ? "skillIds" : "mcpIds"].includes(ref.id) || typeof ref.name !== "string" ||
      !isAbsolute(ref.path || "") || !/^[a-f0-9]{64}$/.test(ref.sha256 || "")
    ) || new Set(manifest.map((ref) => ref.id)).size !== ids.length
  ) throw new Error("市场扩展引用无效");
  if (
    value.pluginPaths?.length || value.pluginSources?.length ||
    ["skill", "mcp"].some((kind) =>
      JSON.stringify(value[kind === "skill" ? "skillPaths" : "mcpConfigPaths"] || []) !==
        JSON.stringify(manifest.filter((ref) => ref.kind === kind).map((ref) => ref.path))
    )
  ) throw new Error("市场模式只能使用所选扩展");
  if (
    manifest.some((ref) =>
      ref.treeSha256 !== undefined && (ref.kind !== "skill" || !/^[a-f0-9]{64}$/.test(ref.treeSha256))
    )
  ) throw new Error("技能目录摘要无效");
  if (
    selection.pluginIds !== undefined &&
    (!Array.isArray(selection.pluginIds) || selection.pluginIds.length > 30 ||
      new Set(selection.pluginIds).size !== selection.pluginIds.length ||
      selection.pluginIds.some((id) => typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)))
  ) throw new Error("插件版本选择无效");
  if (
    manifest.some((ref) =>
      (ref.resourceRoot !== undefined || ref.resourceSha256 !== undefined) &&
      (ref.kind !== "mcp" || !isAbsolute(ref.resourceRoot || "") || !/^[a-f0-9]{64}$/.test(ref.resourceSha256 || ""))
    )
  ) throw new Error("插件资源摘要无效");
  return {
    extensionSelection: {
      skillIds: [...selection.skillIds],
      mcpIds: [...selection.mcpIds],
      ...(selection.pluginIds === undefined ? {} : { pluginIds: [...selection.pluginIds] }),
    },
    extensionManifest: manifest.map(({ id, kind, name, path, sha256, treeSha256, resourceRoot, resourceSha256 }) => ({
      id,
      kind,
      name,
      path,
      sha256,
      ...(treeSha256 ? { treeSha256 } : {}),
      ...(resourceRoot ? { resourceRoot, resourceSha256 } : {}),
    })),
  };
}

// Normalize an employee Runtime and its extension paths.
export const runtime = (value = {}) => {
  const provider = value.provider || "claude-code";
  if (!RUNTIME_IDS.includes(provider)) throw new Error("请选择已支持的 Runtime");
  return {
    ...(value.profileId ? { profileId: String(value.profileId) } : {}),
    ...extensionBinding(value),
    pluginSources: pluginSources(value.pluginSources),
    provider,
    executable: value.executable?.trim() || null,
    model: value.model?.trim() || "",
    effort: effortLevel(provider, value.effort),
    profile: value.profile?.trim() || "",
    skillPaths: Array.isArray(value.skillPaths) ? value.skillPaths.map((path) => resolve(path)) : [],
    pluginPaths: Array.isArray(value.pluginPaths) ? value.pluginPaths.map((path) => resolve(path)) : [],
    mcpConfigPaths: Array.isArray(value.mcpConfigPaths) ? value.mcpConfigPaths.map((path) => resolve(path)) : [],
  };
};

// Validate workspace-relative deliverable paths.
function documentPaths(value = []) {
  if (!Array.isArray(value)) throw new Error("节点交付位置必须是相对路径数组");
  return [
    ...new Set(value.map((item) => {
      const path = text(item, "节点交付位置"), parts = path.replace(/\/$/, "").split("/");
      if (
        isAbsolute(path) || /[\\\0]/.test(path) ||
        parts.some((part) => !part || [".", "..", ".git", ".baton", ".baton-workspace.json"].includes(part))
      ) throw new Error("交付位置必须是工作目录内的规范相对路径，不得包含内部目录");
      return path;
    })),
  ];
}

// Check the writable workflow fields.
export function validateWorkflowInput(input) {
  if (
    Array.isArray(input.nodes) &&
    input.nodes.some((node) =>
      ["ownerRole", "repositoryPath", "reuseOwnerFrom"].some((key) => Object.hasOwn(node || {}, key))
    )
  ) throw new Error("工作流节点仅使用staffingGuidance描述人员需求；不接受ownerRole、repositoryPath或reuseOwnerFrom");
  if (Object.keys(input).some((key) => !["name", "description", "nodes", "edges"].includes(key))) {
    throw new Error("工作流包含未知字段");
  }
  if (
    Array.isArray(input.nodes) && input.nodes.some((node) =>
      node &&
      Object.keys(node).some((key) =>
        ![
          "id",
          "type",
          "title",
          "description",
          "staffingGuidance",
          "dependsOn",
          "handoffFrom",
          "deliverable",
          "artifactPaths",
          "position",
        ].includes(key)
      )
    )
  ) throw new Error("工作流节点包含未知字段");
}

// Validate workflow nodes and edges and derive their relationships.
export function workflow(input = {}, { templateId, system, current = false, enforceBranches = false } = {}) {
  if (!Array.isArray(input.nodes) || !input.nodes.length || input.nodes.length > 100) {
    throw new Error("工作流需要 1 至 100 个节点");
  }
  const optionalText = (value, label, maximum = 20000) => {
    if (value === undefined) return "";
    if (typeof value !== "string" || value.length > maximum) {
      throw new Error(`${label}必须为不超过 ${maximum} 字符的文本`);
    }
    return value.trim();
  };
  const nodes = input.nodes.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("工作流节点必须是对象");
    const nodeId = text(raw.id === undefined ? `node_${index + 1}` : raw.id, "节点 ID");
    if (raw.id !== undefined && !/^[a-z][a-z0-9_]*$/.test(raw.id)) {
      throw new Error("节点 ID 只能使用小写字母、数字和下划线");
    }
    if (raw.type !== undefined && !["process", "condition"].includes(raw.type)) {
      throw new Error("节点类型必须是 process 或 condition");
    }
    const position = raw.position;
    if (
      position !== undefined &&
      (!position || typeof position !== "object" || Array.isArray(position) || Object.keys(position).some((k) =>
        !["x", "y"].includes(k)
      ) || !["x", "y"].every((k) => Number.isFinite(position[k]) && Math.abs(position[k]) <= 100000))
    ) throw new Error("节点坐标需要 -100000 至 100000 的 x、y");
    for (const field of ["dependsOn", "handoffFrom"]) {
      if (raw[field] !== undefined && (!Array.isArray(raw[field]) || raw[field].some((id) => typeof id !== "string"))) {
        throw new Error("节点依赖和交接来源必须是 ID 数组");
      }
    }
    return {
      id: nodeId,
      ...(current || raw.type !== undefined ? { type: raw.type ?? "process" } : {}),
      title: text(raw.title, `第 ${index + 1} 个节点标题`),
      ...(current || raw.description !== undefined ? { description: optionalText(raw.description, "节点说明") } : {}),
      staffingGuidance: optionalText(
        raw.staffingGuidance === undefined
          ? (raw.ownerRole ? `适合由熟悉${raw.ownerRole}相关工作的成员承担；请结合成员提示词和能力判断。` : "")
          : raw.staffingGuidance,
        "人员需求",
      ),
      dependsOn: [...new Set(raw.dependsOn || [])],
      handoffFrom: [...new Set(raw.handoffFrom || [])],
      deliverable: optionalText(raw.deliverable, "交付定义") ||
        (raw.type === "condition"
          ? `依据实际证据判断「${raw.title}」，说明理由并交回经理选择分支。`
          : `完成「${raw.title}」并交付可验收文件。`),
      artifactPaths: documentPaths(raw.artifactPaths, nodeId),
      ...(position === undefined ? {} : { position: { x: position.x, y: position.y } }),
      ...(!current ? { repositoryPath: raw.repositoryPath || null } : {}),
      ...(!current && raw.reuseOwnerFrom ? { reuseOwnerFrom: raw.reuseOwnerFrom } : {}),
    };
  });
  const ids = new Set(nodes.map((node) => node.id));
  if (ids.size !== nodes.length) throw new Error("工作流节点 ID 不能重复");
  for (const node of nodes) {
    if (!/^[a-z][a-z0-9_]*$/.test(node.id)) throw new Error("节点 ID 只能使用小写字母、数字和下划线");
    for (const ref of [...node.dependsOn, ...node.handoffFrom]) {
      if (!ids.has(ref) || ref === node.id) throw new Error(`节点「${node.title}」引用了不存在或自身的依赖节点`);
    }
  }
  if (input.edges !== undefined && !Array.isArray(input.edges)) throw new Error("工作流连线必须是数组");
  const connections = workflowConnections({ nodes, ...(input.edges === undefined ? {} : { edges: input.edges }) });
  if (connections.length > 300) throw new Error("工作流最多 300 条连线");
  const edgeIds = new Set(), pairs = new Set();
  const edges = connections.map((raw, index) => {
    if (
      !raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).some((key) =>
        !["id", "source", "target", "sourcePort", "targetPort", "condition", "description", "dependency", "handoff"]
          .includes(key)
      )
    ) throw new Error("连线字段无效");
    const id = text(raw.id === undefined ? `link_${index + 1}` : raw.id, "连线 ID"),
      pair = JSON.stringify([raw.source, raw.target]);
    if (raw.id !== undefined && !/^[a-z][a-z0-9_]*$/.test(raw.id)) throw new Error("连线 ID 无效");
    if (!/^[a-z][a-z0-9_]*$/.test(id) || edgeIds.has(id)) throw new Error("连线 ID 无效或重复");
    if (!ids.has(raw.source) || !ids.has(raw.target) || raw.source === raw.target) {
      throw new Error("连线必须连接两个不同的现有节点");
    }
    if (pairs.has(pair)) throw new Error("两个节点之间不能重复创建同向连线");
    for (const field of ["dependency", "handoff"]) {
      if (raw[field] !== undefined && typeof raw[field] !== "boolean") throw new Error("连线关系标识必须为布尔值");
    }
    const dependency = raw.dependency ?? false, handoff = raw.handoff ?? true;
    if (!dependency && !handoff) throw new Error("连线至少需要一种交接或前置依赖关系");
    for (const key of ["sourcePort", "targetPort"]) {
      if (raw[key] !== undefined && !["top", "right", "bottom", "left"].includes(raw[key])) {
        throw new Error("连接点必须是 top/right/bottom/left");
      }
    }
    edgeIds.add(id);
    pairs.add(pair);
    return {
      id,
      source: raw.source,
      target: raw.target,
      ...Object.fromEntries(
        ["sourcePort", "targetPort"].filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]]),
      ),
      ...(current || raw.condition !== undefined ? { condition: optionalText(raw.condition, "分支条件", 2000) } : {}),
      description: optionalText(raw.description, "连线说明"),
      dependency,
      handoff,
    };
  });
  if (enforceBranches) assertWorkflowBranches({ nodes, edges });
  for (const [index, node] of nodes.entries()) {
    for (const [field, flag] of [["dependsOn", "dependency"], ["handoffFrom", "handoff"]]) {
      const derived = edges.filter((edge) => edge.target === node.id && edge[flag]).map((edge) => edge.source);
      if (
        input.edges !== undefined && input.nodes[index][field] !== undefined &&
        JSON.stringify([...node[field]].sort()) !== JSON.stringify([...derived].sort())
      ) throw new Error("节点关系与连线定义不一致，请按连线同步依赖和交接来源");
      node[field] = derived;
    }
  }
  const visiting = new Set(), visited = new Set();
  const visit = (nodeId) => {
    if (visiting.has(nodeId)) throw new Error("工作流节点依赖不能形成循环；返工请使用普通交接连线");
    if (visited.has(nodeId)) return;
    visiting.add(nodeId);
    nodes.find((node) => node.id === nodeId).dependsOn.forEach(visit);
    visiting.delete(nodeId);
    visited.add(nodeId);
  };
  nodes.forEach((node) => visit(node.id));
  return {
    id: templateId || id("workflow"),
    system: Boolean(system),
    name: text(input.name, "工作流名称"),
    description: optionalText(input.description, "工作流说明"),
    nodes,
    ...(current || input.edges !== undefined ? { edges } : {}),
  };
}

// Restrict multiple exits to condition nodes.
export function assertWorkflowBranches(definition) {
  const degree = new Map();
  for (const edge of workflowConnections(definition)) degree.set(edge.source, (degree.get(edge.source) || 0) + 1);
  const node = definition.nodes.find((node) => node.type !== "condition" && degree.get(node.id) > 1);
  if (node) throw new Error(`流程节点「${node.title}」最多一条出口连线；多个出口请改为条件节点。`);
}

// Build a default employee record.
export function agent(id, name, description, color, provider, kind = "business") {
  return {
    id,
    name,
    initials: name.slice(0, 2).toUpperCase(),
    color,
    description,
    kind,
    systemPrompt: `${description} 评估交接并完成可核验交付，信息不足时向合适成员咨询。`,
    capabilities: [],
    runtime: runtime({ provider, extensionSelection: { pluginIds: [], mcpIds: [] }, extensionManifest: [] }),
    allowedTools: [],
    status: "active",
    system: false,
    createdAt: now(),
  };
}

// Effort vocabularies come from the real CLIs (claude --help effort levels;

// codex debug models supported_reasoning_levels, codex-cli 0.160.0). Codex does
// not locally reject unknown effort values, so the platform must reject values
// outside the known vocabulary instead of inventing per-model tables here.
const EFFORT_LEVELS = RUNTIME_EFFORT_LEVELS;

// Validate the selected provider’s reasoning effort.
function effortLevel(provider, value) {
  const item = value ?? "";
  if (typeof item !== "string" || item.length > 64 || /[\0\r\n]/.test(item)) {
    throw new Error("Runtime 配置必须为单行文本");
  }
  const trimmed = item.trim();
  if (
    trimmed &&
    !(provider === "opencode" ? /^[a-zA-Z0-9_.-]{1,64}$/.test(trimmed) : EFFORT_LEVELS[provider].includes(trimmed))
  ) throw new Error(`思考等级必须是 ${EFFORT_LEVELS[provider].join(" / ")} 之一或留空`);
  return trimmed;
}

// Normalize the fields owned by a Runtime connection.
export function runtimeConnection(value = {}) {
  const provider = value.provider || "claude-code";
  if (!RUNTIME_IDS.includes(provider)) throw new Error("请选择已支持的 Runtime");
  const result = { provider };
  for (const key of ["model", "executable", "profile"]) {
    const item = value[key] ?? "";
    if (typeof item !== "string" || item.length > 4096 || /[\0\r\n]/.test(item)) {
      throw new Error("Runtime 配置必须为单行文本");
    }
    result[key] = item.trim() || (key === "executable" ? null : "");
  }
  result.effort = effortLevel(provider, value.effort);
  if (result.effort && !result.model && ["cursor", "gemini", "opencode"].includes(provider)) {
    throw new Error("请先选择模型，再指定思考等级");
  }
  return result;
}
