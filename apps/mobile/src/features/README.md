# 手机端业务界面

- `tasks/` 维护任务行、表单、操作与状态模型，`workspace/` 绘制运行详情、协作、文件和控制台。
- `chats/` 维护会话模型和成员选择，`messages/` 提供消息行、日期和附件组件。
- `automations/` 处理自动化状态与触发记录行。
- `directory/` 处理员工、团队、角色、工作流和扩展目录的请求与页面组件。
- `catalog.ts` 汇总代码共用的目录信息，`settings.tsx` 提供共用设置界面。

tasks/projects.ts 维护项目筛选及写入参数，tasks/project-picker.tsx 提供筛选、表单和批量移动共用的项目选择器。

新建任务成员使用 FlatList 和固定搜索栏，只按名字筛选。工作区发送和重试按请求 ID 与服务端记录合并，仅移除已经提交的文字和附件。
