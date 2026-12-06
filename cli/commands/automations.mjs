import { automations as inputs } from '../../client/contracts/automations.mjs';
import { usageHelp } from './usage.mjs';
import { taskExample } from './tasks.mjs';

export const automations = {
  description: "全自动定时任务；独立于普通任务列表，触发详情复用任务工作区。",
  path: "/api/automations",
  key: "automations",
  operations: ["list", "get", "create", "update", "delete", "trigger", "triggers", "usage"],
  schema: inputs.create.body,
  example: {
    ...taskExample,
    objective: "根据已有资料生成简报，缺失事实由经理协调，不向人类澄清。", cron: '0 9 * * 1-5', enabled: true
  },
  notes: [
    "list --search 文本 --status enabled|disabled --page N；triggers ID --status 状态 --page N，均由服务端分页，--all 显式逐页读取。",
    "自动化按本机当地时间执行；不接受 timeZone 输入。workflowTemplateId 可留空使用默认协作。",
    "trigger ID 生成任务标题为 自动化名称#yyyy-MM-dd HH:mm:ss（24 小时制）；定时取计划时刻，手动取触发时刻。回执返回 taskTitle；未生成任务为 null。",
    "get ID 的 latestExecution 返回最近实际运行的 runId、taskId、startedAt 和 status；尚未运行时为 null。",
    "triggers ID 和 latestTrigger 返回真实 taskTitle，未生成任务为 null；已有任务标题不随自动化改名重写。",
    "update ID 为部分更新；enabled=false 停用；delete ID --yes 永久删除已停用自动化及全部触发记录和对应任务，先终止仍在执行的任务。",
    "trigger ID 立即执行并可能消耗模型额度，不改变计划时间；返回 failed/skipped 时没有启动新任务。下一轮实际开始前自动确认已结束执行的待验收前轮。",
    "自动化没有人类协作/澄清；操作者在客户端暂停、重试、终止或提前确认。"
  ],
  operationInputs: { usage: usageHelp("/api/automations/{id}/usage", {}) }
};
