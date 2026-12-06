import { storage as inputs } from '../../client/contracts/storage.mjs';

export const storage = {
  description: "查询存储用量，显式回收空间，或查询和切换工作目录。",
  path: "/api/settings/workspace",
  operations: ["get", "update", "usage", "clean"],
  schema: inputs.update.input,
  example: { workspaceRoot: "/absolute/baton" },
  operationInputs: {
    usage: {
      path: "/api/settings/storage",
      schema: inputs.usage.body,
      example: {},
      inputMode: "按需统计，返回 computedAt 和 items。各项含 id、bytes、reclaimableBytes、computedAt，旧版和未识别目录另含 name、path。"
    },
    clean: {
      path: "/api/settings/storage/clean",
      schema: inputs.clean.input,
      example: { target: "logs", olderThanDays: 7 },
      inputMode: "命令选项 --target、--older-than-days、--yes；返回 target、freedBytes 和 details。"
    }
  },
  notes: [
    "get 无资源 ID，返回实际工作目录、业务数据库、执行资料、JSON 配置清单、扩展及认证/日志位置；businessRoot 为 workspaceRoot/records 的只读计算结果，不能写入配置。",
    "update --file location.json --yes 显式确认清除全部任务、运行历史和沟通会话，保留员工、角色、团队、工作流、自动化配置及账号。无资源 ID；必须空闲，执行/排队任务、沟通或并发写入返回失败。成功回执 " +
      "restarting=true 表示已接受切换请求，客户端随后重启，数据库路径固定；再次 storage get 核验实际位置，勿因连接切换盲目重发。",
    "仅使用受认证 HTTP，不直接访问数据库或认证文件；认证/CLI 端点位置保持不变。",
    "新普通任务与自动化统一使用 <工作目录>/tasks/<TaskID>/<RunID>；沟通首次执行分配 <工作目录>/communications/<会话ID>，群聊成员共享工作目录但会话独立。已有分配目录保留原路径。",
    "usage 按需统计 SQLite、执行记录、安装副本和运行日志。浏览器数据、桌面日志与崩溃转储、旧版目录与未识别目录仅展示。",
    "clean 需要 --target 和 --yes；仅 logs 可指定 --older-than-days，默认 7 天。执行中拒绝清理；成功返回实际释放字节。"
  ]
};
