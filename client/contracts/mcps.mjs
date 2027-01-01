import { str, object, operation } from './schema.mjs';
import { extensionDirectory } from './queries.mjs';

const mcp = object({
  name: str("安装名称，最多80字符；重复 create 时同名覆盖（去首尾空格、区分大小写）。"),
  description: str("说明，最多500字符。"),
  content: str("JSON字符串：只含一个mcpServers服务。stdio、SSE、Streamable HTTP 各 Runtime 均支持；HTTP 类型接受 http/streamableHttp/streamable-http。stdio " +
    "可选 cwd（绝对目录）、env_vars（环境变量名数组），通过统一私有启动器在各 Runtime 中保留这些配置。")
}, ["name", "content"]);

const updateInput = object({
  name: str("可选新名称，最多80字符。"),
  description: str("可选新说明，最多500字符；空串清除。"),
  content: str("可选完整 MCP JSON 字符串；省略保留配置。get 中未改动的隐藏值在相同 JSON 位置保留原值；删除字段清除，修改服务名或凭据字段时填写真实新值。支持 stdio/SSE/HTTP，字段规则与 create 相同。")
});

// HTTP receives a description even when the CLI filled in the empty default.
function mcpBody(input, required) {
  const { name, description } = input.properties;
  return object({ ...input.properties, name: { ...name, maxLength: 80 }, description: { ...description, maxLength: 500 } }, required);
}

export const mcps = {
  "check-compatibility": operation(),
  list: operation(undefined, object({...extensionDirectory.properties,online:{type:'boolean',description:'查询公共 MCP 市场。'}})),
  import: operation(object({
    catalogId: {...str("公共 MCP 条目名称。"),pattern:"^[a-z0-9][a-z0-9-]{0,79}$"},
    catalogRevision: {...str("目录提交，本机服务必填，HTTPS 服务可选，变化时拒绝安装。"),pattern:"^[a-f0-9]{40}$"}
  },["catalogId"])),
  get: operation(),
  create: operation(mcpBody(mcp, [...mcp.required, 'description']), undefined, mcp),
  update: operation({ ...mcpBody(updateInput, []), minProperties: 1 }, undefined, updateInput),
  delete: operation(),
  tools: operation(object({
    oauth: {type:'string',enum:['authorize','reauthorize','logout'],description:'本机浏览器授权、重新授权或清除本机凭据。'},
    refresh: { type: 'boolean', description: '刷新已保存的工具发现结果。' }
  }))
};
