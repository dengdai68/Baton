import { object, strings } from './schema.mjs';
export const selection = object({
  pluginIds: strings('已安装插件版本 ID；完整插件中的 Skill 交给所选 Runtime 原生注册、按需激活，不把安装路径写入应用系统指令，不强制读取全部 Skill。先 plugins list/get 查看。'),
  mcpIds: strings('独立 MCP 版本 ID；从 mcps list 查询，可多个，必须兼容所选 Runtime。仅加载员工所选服务和平台历史工具，不继承全局 MCP 或 Codex Apps；Runtime 基础文件/Shell 工具仍可用。')
}, ['pluginIds', 'mcpIds']);
