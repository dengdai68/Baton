# 工作空间连接与会话

登录页支持 Server 地址和账号直连，也可扫描 Mac 二维码。令牌对原子保存在系统安全存储中。前台计时、唤醒和请求共用续期操作。

`link.ts` 解析登录地址，`store.ts` 保存地址、会话和本机偏好，`session.tsx` 向页面提供当前连接及重连状态。工作空间服务端契约见 [工作空间服务文档](../../../../docs/31-workspace-service.md)。

扫码解析保留 Relay 地址的协议，v1 的主机字段对应 HTTPS，v2 携带完整的 HTTP(S) origin。

push.ts 串行处理注册、token 轮换和注销。push-lifecycle.tsx 核对认证工作空间后处理冷启动及前台通知点击，notification-route.ts 只允许受支持事件导航至对应资源。
