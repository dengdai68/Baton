import { runtimeProfiles as inputs } from '../../client/contracts/runtime-profiles.mjs';

export const runtimes = {
  description: "固定十四种原生 CLI Runtime，各一项；开关与模型配置共享，冻结工作不变。",
  path: "/api/settings/runtime-profiles",
  key: "profiles",
  operations: ["list", "get", "update", "test", "models", "update-status", "check-update", "upgrade"],
  operationInputs: Object.fromEntries(['update-status','check-update','upgrade'].map(op=>[op,{
    schema:inputs[op].body, example:{}, inputMode:'只接受 Runtime 引用，upgrade 另需 --yes。'
  }])),
  schema: inputs.update.body,
  example: { enabled: true, model: "", effort: "" },
  notes: [
    "check-update ID 手动检查版本。服务启动 30 秒后、每 6 小时及重新启用时自动检查，不自动升级。",
    "update-status ID 返回 phase、current、latest、canUpdate 及可选 source、reason、checkedAt（上次完成检查的 Unix 毫秒时间）。checking/updating 表示进行中，available 可升级，updated 已核验，unsupported 不支持，check_failed/update_failed 需重新检查。",
    "upgrade ID --yes 在服务主机更新已检查的 Runtime，影响后续调用。不同 Runtime 可同时升级，须分别用 update-status ID 确认结果。",
    "每种 Provider 仅一项，不能 create/delete/命名；按 ID、完整展示名称或 claude-code/codex/dsh/cursor/gemini/qwen/kimi/pi/opencode/antigravity/grok/muse/trae/qoder 引用。" +
      "list/get 返回只读 capabilities（结构化输出、Hook、会话和控制能力）、installed 与实际 enabled；未安装（或当前客户端 PATH 找不到可执行文件）时 enabled 固定为 false，拒绝修改 enabled；安装不等于授权或调用成功。",
    "update 是 environment/model/effort/enabled 非空部分更新；名称、Provider、CLI 路径和 Codex profile 不可写。停用阻止新任务、沟通和后续调用，不中断已执行调用；重新启用后按原恢复入口继续。",
    "test ID --yes 会实际调用模型，最长约90秒且可能消耗额度；停用时拒绝测试。",
    "models PROVIDER [--refresh] 查询本机真实目录；默认缓存30秒，--refresh 强制重新查询，并发请求合并。查询来源（Codex 用 codex debug models，DeepSeek Harness " +
      "用原生 SDK），不支持 --executable；Cursor/Gemini/Kimi/Pi/OpenCode 查询原生目录，Qwen 投影本机模型配置与官方 OAuth 别名；失败明确报错，不编造目录，保留手工输入；目录可见不代表账号实际可用。",
    "model 也接受手工输入，effort 按 Provider 和已知模型支持校验；保存影响当前员工及后续工作，已有快照不变。"
  ]
};
