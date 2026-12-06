import { object, operation } from './schema.mjs';

const location = object({
  workspaceRoot: {
    type: "string",
    description: "工作目录绝对路径，默认 ~/.baton/workspace；任务与沟通正文和 Trace 由 records 保存。业务 SQLite 与历史索引固定在配置根的 sqlite/，原目录文件保留原位。",
    maxLength: 4096
  }
}, ["workspaceRoot"]);

const cleanInput = object({
  target: { type: "string", enum: ["database", "extensions", "hidden-artifacts", "logs"] },
  olderThanDays: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "仅日志适用，默认 7 天。" }
}, ["target"]);

export const storage = {
  get: operation(),
  update: operation(object({
    ...location.properties,
    clearTaskHistory: { type: 'boolean', description: '确认清除任务历史。' }
  }, location.required), undefined, location),
  usage: operation(),
  clean: operation(object({
    ...cleanInput.properties,
    target: { ...cleanInput.properties.target, description: '要清理的受管存储分类。' }
  }, cleanInput.required), undefined, cleanInput)
};
