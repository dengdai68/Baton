import { communications as inputs } from '../../client/contracts/communications.mjs';

export const communications = {
  description: "长期私聊与独立群聊；与桌面共用会话、消息、附件、失败重试和脱敏控制台。",
  path: "/api/communications",
  key: "conversations",
  operations: [
    "list",
    "get",
    "create",
    "update",
    "delete",
    "message",
    "read",
    "retry",
    "stop-discussion",
    "stop-execution",
    "console",
    "console-content",
    "attachment"
  ],
  schema: inputs.create.input,
  example: { kind: "group", name: "研发讨论", memberAgentIds: ["<员工ID>"] },
  operationInputs: {
    "stop-discussion": { schema: inputs["stop-discussion"].body, example: { messageId: "<群聊消息 ID>" } },
    "stop-execution": { schema: inputs["stop-execution"].body, example: { traceId: "<正在运行的 Trace ID>" } },
    update: { schema: inputs.update.body, example: { name: "新的群名称" } },
    message: {
      schema: inputs.message.input,
      example: { content: "请分析这个问题", clientRequestId: "chat_request_001", mentionAgentIds: [] }
    },
    read: { schema: inputs.read.body, example: { messageId: "<消息ID>" } },
    retry: { schema: inputs.retry.input, example: { deliveryId: "<投递ID>" } }
  },
  notes: [
    "list [--page N | --all] 与桌面会话列表同一分页，最近活动在前；get ID [--page N | --all] 每页 20 条消息及投递状态、最新在前，--page 向更早翻页，不自动标记已读。成员仅返回 ID/名称/状态，不展开职责提示词。",
    "create --file：kind=agent 配 targetId，复用该员工长期私聊；kind=group 配 memberAgentIds，可选 name，每次新建独立群聊。parentId 创建独立话题。update 可修改群名称和成员。群聊省略 mentionAgentIds 时解析正文 @姓名，无点名或显式 [] 时全员回复。员工回复仅唤醒明确点名的成员。stop-discussion 只停止消息所属讨论；" +
      "delete ID --yes 仅删除群聊，正在回复时拒绝，历史保留。",
    "message ID --file 使用客户端生成并持久保存的 clientRequestId；重试原输入沿用同 ID，服务返回原消息，不重复唤醒。附件字段与任务相同；成功回执为已保存/入队，不表示员工已回复。retry ID " +
      "--file 指定失败 deliveryId，沿用原消息及会话。也可用新的 clientRequestId 直接发送新消息，无需先重试。",
    "read ID --file 指定 messageId 标记已读；不隐式修改读取状态。",
    "console ID [--agent AGENT_ID] [--before EVENT_ID] [--follow] 与任务控制台同一分页/持续读取语义；console-content ID --event EVENT_ID " +
      "读取已保存脱敏正文；attachment ID --attachment ID --output LOCAL 下载本会话附件，不覆盖本机文件。",
    "get 的 sequence 是会话内从 1 开始的消息序号，翻页不重置。",
    "get 返回等待投递的 autoRetry（attempt、limit、nextRetryAt）。瞬时故障每 3 分钟重试，最多 3 次。"
  ]
};
