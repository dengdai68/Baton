# 工作空间网关网页

`index.html`、`app.js` 和 `style.css` 由 [工作空间网关](../../server/workspace-http.mjs) 提供，用于地址登录和服务端工作空间浏览。带桌面会话的本机模式也能从网关加载 Mac 的任务界面。`request-id.mjs` 供提交操作生成请求标识。

普通任务和自动化的创建表单共用标题、目标、成员、经理和工作流。自动化另填 Cron。
