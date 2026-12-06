import { str, strings, object, operation } from './schema.mjs';
import { directory } from './queries.mjs';

const node = object({
  id: { ...str('当前工作流内唯一 ID；省略按数组顺序生成 node_N，小写字母开头，包含字母/数字/下划线。'), pattern: '^[a-z][a-z0-9_]*$' },
  type: {
    type: 'string',
    enum: ['process', 'condition'],
    description: '节点类型：process 流程（默认，最多一条出口），condition 条件判断（允许多出口）；由经理按实际证据选择满足条件的一条出线，不由平台执行表达式。'
  },
  title: str('节点展示名称。'),
  description: { ...str('节点完整说明；可省略为空。'), maxLength: 20000 },
  staffingGuidance: { ...str('可选人员需求；省略为空，由项目经理根据节点说明和成员能力选人。'), maxLength: 20000 },
  position: object({
    x: { type: 'number', minimum: -100000, maximum: 100000, description: '画布横坐标。' },
    y: { type: 'number', minimum: -100000, maximum: 100000, description: '画布纵坐标。' }
  }, ['x', 'y']),
  dependsOn: strings('本工作流前置节点 ID；不能引用自己/不存在节点或形成环。'),
  handoffFrom: strings('需读取交接的节点 ID；不是硬编码成员指派。'),
  deliverable: { ...str('可选交付定义；省略或空白使用服务端默认：流程节点交付可验收文件，条件节点说明判断证据并交回经理。真实文件交付不能用模型摘要代替。'), maxLength: 20000 },
  artifactPaths: {
    type: 'array',
    items: {
      type: 'string',
      pattern: /^(?!\/)(?!.*\\)(?!.*\/\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!.*(?:^|\/)(?:\.git|\.baton|\.baton-workspace\.json)(?:\/|$))[^\0]+$/.source
    },
    description: '建议交付位置：工作目录内的规范相对文件或目录路径，如 artifacts/video/、reports/ 或 summary.md；缺省为空，由职责交付要求决定。不限定 docs，不是文件操作或接纳白名单，不能包含 .git/.baton 内部目录。'
  }
}, ['title']);

const workflowEdge = object({
  id: { ...str('工作流内唯一连线 ID；省略按数组顺序生成 link_N。'), pattern: '^[a-z][a-z0-9_]*$' },
  source: str('起点节点 ID。'),
  target: str('终点节点 ID；不能等于起点，不能重复同向连线。'),
  sourcePort: { type: 'string', enum: ['top', 'right', 'bottom', 'left'], description: '可选起点连接侧；省略由视图自动选择，不影响执行。' },
  targetPort: { type: 'string', enum: ['top', 'right', 'bottom', 'left'], description: '可选终点连接侧；省略由视图自动选择，不影响执行。' },
  condition: { ...str('自然语言分支条件，默认空文本；条件节点的出线按此条件选择。'), maxLength: 2000 },
  description: { ...str('连线的完整交接说明，可省略为空；作为自然语言提供给经理。'), maxLength: 20000 },
  dependency: { type: 'boolean', description: '前置依赖，默认 false；此类关系不能形成循环。' },
  handoff: { type: 'boolean', description: '读取交接来源，默认 true；普通交接允许返工回路。' }
}, ['source', 'target']);

const workflow = object({
  name: str('唯一工作流名称。'),
  description: { ...str('适用目标和边界，可省略为空。'), maxLength: 20000 },
  nodes: {
    type: 'array',
    minItems: 1,
    maxItems: 100,
    items: node,
    description: '完整节点定义；ID 省略生成 node_N。最简只需 title 和 description，节点不绑定员工。'
  },
  edges: {
    type: 'array',
    maxItems: 300,
    items: workflowEdge,
    description: '完整连线定义；提供时作为关系来源，节点 dependsOn/handoffFrom 若同时提供必须一致；省略时由这两个字段生成。空数组表示无连线。'
  }
}, ['name', 'nodes']);

export const workflows = {
  list: operation(undefined, directory),
  get: operation(),
  create: operation(workflow),
  update: operation(workflow),
  delete: operation()
};
