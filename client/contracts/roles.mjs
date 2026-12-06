import { str, object, operation } from './schema.mjs';
import { directory } from './queries.mjs';
import { selection } from './extensions.mjs';

const role = object({
  extensionSelection: { ...selection, description: '角色共用插件/MCP；创建省略为空，更新省略保持，两个空数组清空。员工执行时与自身选择合并去重，不改冻结历史。' },
  name: { ...str('角色名称，必填，最多 80 字符；不要求唯一，引用以 ID 为准。'), maxLength: 80 },
  prompt: str('共用系统提示词纯文本，必填；绑定员工的沟通与任务执行都会把它并入应用系统/developer 指令，与员工自身提示词共存，不进入每轮用户消息。')
}, ['name', 'prompt']);

const patch = { ...role, required: [] };

export const roles = {
  list: operation(undefined, directory),
  get: operation(),
  create: operation(role),
  update: operation({ ...patch, minProperties: 1 }, undefined, patch),
  delete: operation()
};
