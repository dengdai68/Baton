import { notifications as inputs } from '../../client/contracts/notifications.mjs';

export const notifications = {
  description: "查看通知偏好、修改 Mac 和手机的投递设置。",
  path: "/api/settings/notifications",
  operations: ["get", "update"],
  schema: inputs.update.input,
  example: {
    events: { "run.failed": { desktop: true, push: false } },
    reminderHours: 12,
    showNames: false
  },
  inputMode: "提交部分字段，仅更新列出的通知类型和渠道。",
  operationInputs: {
    get: { schema: inputs.get.body, example: {} }
  },
  notes: ["get 和 update 返回完整偏好。"]
};
