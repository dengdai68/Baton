# 手机端通用组件

任务协作使用 header.tsx 的 leadingTitleOptions，把标题和返回按钮放在同一行。返回按钮保留 44 点布局宽度，标题利用按钮末端的留白，图标位置不变。

这里维护按钮、导航控件、表单、输入框、状态提示和 Markdown 等通用界面组件。页面业务逻辑见 [features/](../features/README.md)，颜色和间距来自 [theme/](../theme/README.md)。

沟通与协作记录共用 `composer.tsx`。Android 的原生键盘测量视图放在禁用指针事件的 React Native `View` 内，屏幕仍可接收文本框、发送按钮和列表的触摸。

Markdown 用 renderImage 将任务中的本地图片引用交给协作记录读取，原生图片控件和可选择文字分开排版。

点名文字共用 text.tsx 的 mentionStyle。composer.tsx 在多行编辑框下绘制原生圆角底色，markdown.tsx 在 Android 正文中沿文字排版路径绘制圆角底色，保留原生选择与复制能力。iOS 正文使用带左右留白的行内圆角视图。

Markdown 优先复用文件预览中的流程图。对话和任务正文按工作区查询图像，未命中或断线时保留可复制代码。WebView 禁用脚本和文件访问。

Markdown 将当前生效的 scheme 传给流程图的图片容器，以便手动选择的应用外观覆盖系统外观。
