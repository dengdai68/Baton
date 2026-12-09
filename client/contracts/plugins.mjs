import { str, object, operation } from './schema.mjs';
import { extensionDirectory } from './queries.mjs';

const source = object({
  url: str("无凭据 HTTPS Git 插件、市场或裸 Skill 仓库地址，安装来源中的全部插件。"),
  path: str("本机插件、市场或裸 Skill 的绝对目录。"),
  catalogId: { ...str("公共市场条目名。url、path、catalogId 三选一。"), pattern: "^[a-z0-9][a-z0-9-]{0,79}$" },
  catalogRevision: { ...str("可选，在线列表返回的目录提交。目录已变化时请刷新后重试。"), pattern: "^[a-f0-9]{40}$" }
});

export function pluginSourceIssue(input) {
  if ([input.url, input.path, input.catalogId].filter(value => value !== undefined).length !== 1)
    return "安装参数需要且仅接受一个 url、path 或 catalogId";
  if (input.catalogRevision && !input.catalogId) return "catalogRevision 只能用于公共市场条目";
}

export const plugins = {
  "check-compatibility": operation(),
  list: operation(undefined, object({ ...extensionDirectory.properties, online: { type: "boolean", description: "读取公共市场，可按名称、说明或来源搜索。" } })),
  get: operation(),
  import: operation(source),
  delete: operation(),
  updates: operation(),
  "check-updates": operation()
};
