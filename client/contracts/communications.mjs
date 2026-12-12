import { str, strings, object, empty, operation } from './schema.mjs';
import { page, history, consoleQuery, attachmentQuery } from './queries.mjs';
import { attachmentFields, clientRequestId, uploadedMessage } from './messages.mjs';

const chat = object({
  kind: { type: 'string', enum: ['agent', 'group'] },
  targetId: str('私聊员工 ID，仅 kind=agent 使用。'),
  name: str('群名称；省略由 Store 按成员名称生成。'),
  memberAgentIds: { ...strings('群聊独立成员 ID 集合；至少一位。团队请先查询成员，不保存团队绑定。'), uniqueItems: true }
}, ['kind']);

const chatMessage = object({
  ...attachmentFields,
  clientRequestId,
  content: { ...str('消息正文；有附件时可空。'), maxLength: 32000 },
  mentionAgentIds: { ...strings('群聊明确 @ 的成员 ID；省略或 [] 发给全部可用成员。私聊交给唯一员工。'), uniqueItems: true }
}, ['content', 'clientRequestId']);

const updateInput = {
  ...object({
    name: str("群名称"),
    memberAgentIds: {
      type: "array",
      items: { type: "string" },
      description: "完整成员 ID 集合；[] 清空，省略保留。",
      uniqueItems: true
    }
  }),
  minProperties: 1
};

const readInput = object({ messageId: str("本会话已显示的消息 ID；标记已读，不发送消息。") }, ["messageId"]);

const retryInput = object({ deliveryId: str("本会话失败投递 ID；从 get 的 deliveries 查询。") }, ["deliveryId"]);

export const communications = {
  list: operation(undefined, object({ page })),
  get: operation(undefined, object({ ...history.properties, since: str('上次读取的会话版本，用于判断是否更新。') })),
  create: operation(object({
    ...chat.properties,
    kind: { ...chat.properties.kind, description: 'agent 私聊，group 群聊。' }
  }, chat.required), undefined, chat),
  update: operation(updateInput),
  delete: operation(),
  message: operation(uploadedMessage(chatMessage, ['clientRequestId']), undefined, chatMessage),
  read: operation(readInput),
  retry: operation(empty, undefined, retryInput),
  console: operation(undefined, consoleQuery),
  "stop-execution": operation(object({traceId:str("当前成员正在执行的 Trace ID。")},["traceId"])),
  "console-content": operation(),
  attachment: operation(undefined, attachmentQuery)
};
