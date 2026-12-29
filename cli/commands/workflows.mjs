import { workflows as inputs } from '../../client/contracts/workflows.mjs';

export const workflows = {
  description: "工作流自然语言职责图；不预绑定员工，项目经理负责按能力选人。",
  path: "/api/workflow-templates",
  key: "workflowTemplates",
  operations: ["list", "get", "create", "update", "delete"],
  schema: inputs.create.body,
  example: {
    name: "知识简报与独立核查",
    nodes: [
      { id: "write", title: "整理知识简报", description: "根据输入资料撰写简报，区分事实与推断。" },
      { id: "review", type: "process", title: "核查是否通过", description: "核对引用、内容和交付结果，说明判断证据。" },
      { id: "deliver", title: "整理交付", description: "整理通过核查的内容。" }
    ],
    edges: [
      {
        source: "write",
        target: "review",
        sourcePort: "right",
        targetPort: "left",
        description: "简报完成后交给独立成员核查。"
      },
      { source: "review", target: "deliver", condition: "核查通过" },
      { source: "review", target: "write", condition: "发现需修改的问题", description: "说明问题与证据后返工。" }
    ]
  },
  notes: [
    "update 是完整替换，先 get 再编辑；支持节点 type（process/condition）、description/position 和 edges 的 condition/description，与 App 自动布局同协议，首个节点为起点。",
    "执行已保存的流程图：tasks create --workflow ID_OR_NAME --file task.json --start；task.json 提供 title、objective、" +
      "memberAgentIds/teamIds。没有独立的工作流运行引擎，复用任务中心执行与协作。",
    "每个节点可有多个出口，用 condition 填写说明，最多一个留空作为默认出口。sourcePort/targetPort可选top/right/bottom/left。edges 是交接说明图，经理仍负责派工；经理按自然语言 " +
      "condition 选择单条分支，不执行代码表达式；普通交接允许回路，前置依赖不能成环。",
    "delete ID --yes 显式确认；存在真实引用时服务拒绝，不删除历史Task/Run。示例身份不构成保护。"
  ]
};
