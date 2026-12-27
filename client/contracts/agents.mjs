import { str, strings, object, operation } from './schema.mjs';
import { activeStatus, directory } from './queries.mjs';
import { selection } from './extensions.mjs';
import { environmentEntries } from './runtime-profiles.mjs';
import { usage } from './usage.mjs';

const runtime = object({
  environment: environmentEntries,
  profileId: str('固定 Runtime 配置 ID，先 runtimes list；省略默认 Claude Code。停用项不可新绑定，员工不拥有连接参数。'),
  modelOverride: str('员工模型 ID。创建省略或传空字符串使用 Runtime 默认值；更新省略保留。切换 Runtime 时重新选择。'),
  effortOverride: str('员工思考等级。创建省略或传空字符串使用 Runtime 默认值；候选见 runtimes models。'),
  extensionSelection: selection
});

const agent = object({
  name: str('员工名称，必填；get/update 使用精确 ID，不用名称作标识。'),
  kind: {
    type: 'string',
    enum: ['business', 'manager'],
    description: '保留存储字段，省略默认business；不决定任务经理或权限。仓库地址与工作说明写入 systemPrompt，不提供研发类型或仓库绑定。'
  },
  description: str('能力简介，项目经理据此判断谁适合承担工作。'),
  systemPrompt: str('员工长期执行与协作规则，通过 Runtime 应用系统指令传递；工作流仅经理持有。不是权限来源，不覆盖当前入口或授予额外操作权限。'),
  roleIds: {
    ...strings('可选：roles list 返回的角色 ID 数组，按数组顺序合并共用提示词至应用系统/developer 指令。create 省略为空；update 省略保持不变，[] 清空。不接受旧 roleId。'),
    uniqueItems: true
  },
  capabilities: strings('能力标签，如中文编辑、事实核查、Node.js；用于人员选择说明。'),
  status: { type: 'string', enum: ['active', 'inactive'], description: '创建和编辑均支持可用/停用，默认 active；不改冻结历史。' },
  runtime
}, ['name']);

export const agents = {
  list: operation(undefined, object({ ...directory.properties, status: activeStatus, role: str('绑定角色 ID。'), team: str('团队 ID；none 只查未加入任何现存团队的员工。与角色、搜索、状态组合后分页。') })),
  get: operation(),
  create: operation(agent),
  update: operation({ ...agent, required: [] }),
  delete: operation(),
  memories: operation(undefined, directory),
  'update-memory': operation(object({content: str('更正后的完整正文，去掉首尾空白后为 1–2000 个字符。')}, ['content'])),
  'delete-memory': operation(),
  usage
};
