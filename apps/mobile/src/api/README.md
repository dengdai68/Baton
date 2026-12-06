# 工作空间 API

`contracts.generated.ts` 包含由共享 HTTP 契约生成的请求体、查询参数和枚举。更新方法见[手机端说明](../../README.md#请求类型维护)。

`attachments.ts` 顺序上传消息附件，重试时复用已取得的 ID。

`client.ts` 复用原生传输模块，负责服务地址、认证、设备信息及统一的错误处理。`queries.ts` 将接口封装成页面可订阅的请求。登录状态和当前地址由 [workspace/](../workspace/README.md) 管理。
