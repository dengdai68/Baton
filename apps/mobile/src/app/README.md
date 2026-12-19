# 手机端路由

`_layout.tsx` 定义应用顶层导航，`connect.tsx` 处理地址与账号登录。路由组 `(workspace)/` 提供任务、沟通、自动化和更多四个标签。平级的 `task/`、`chat/`、`automation/`、`directory/` 与 `settings/` 分别容纳详情、编辑页和设置页。业务组件位于 [features/](../features/README.md)。

settings/notifications.tsx 展示系统权限和当前设备的推送注册，并提供授权、注销及系统设置入口。

更多页用单列等尺寸卡片进入数字员工、工作流和扩展中心，任务与沟通控制台采用模态页面，离开时返回原页面。
