import { notifications as inputs } from '../../client/contracts/notifications.mjs';

export const notifications = {
  description: "查看通知偏好、修改 Mac 和手机的投递设置，或向已注册设备发送测试通知。",
  path: "/api/settings/notifications",
  operations: ["get", "update", "test"],
  schema: inputs.update.input,
  example: {
    events: { "run.failed": { desktop: true, push: false } },
    reminderHours: 12,
    showNames: false
  },
  inputMode: "提交部分字段，仅更新列出的通知类型和渠道。",
  operationInputs: {
    get: { schema: inputs.get.body, example: {} },
    test: {
      path: "/api/settings/notifications/test", schema: inputs.test.body, example: {},
      inputMode: "可省略请求体。指定设备时传入 deviceId；格式错误由 CLI 和 HTTP 400 以相同字段路径说明。"
    }
  },
  notes: ["get 和 update 返回完整偏好。", "test 可选 --file 提供 deviceId，省略时测试全部已注册设备。返回 queued 设备数；最近发送结果在 Mac 通知设置中查看。"]
};
