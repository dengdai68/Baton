import { str, object, operation } from './schema.mjs';
import { extensionDirectory } from './queries.mjs';

const source = object({
  url: str("无凭据 HTTPS Git 插件、市场或裸 Skill 仓库地址，与 path 二选一；来源中的全部插件或 Skill 一起安装。"),
  path: str("本机插件、市场或裸 Skill 的绝对目录，与 url 二选一。")
});

export const plugins = {
  "check-compatibility": operation(),
  list: operation(undefined, extensionDirectory),
  get: operation(),
  import: operation(source),
  delete: operation(),
  updates: operation(),
  "check-updates": operation()
};
