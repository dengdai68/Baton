export const auth = {
  login: "auth login --username 用户名：回车后提示输入密码，隐藏输入；Ctrl+C/EOF 取消。脚本/AI通过显式 --password-stdin 管道输入；不接受 --password，不读取浏览器会话，复用目标实例的管理员认证。",
  status: "auth status：验证客户端共享授权或独立 CLI 会话；不输出 cookie。",
  logout: "auth logout：只撤销独立 CLI 会话；共享授权请在客户端退出登录，不停止任务。",
  storage: "默认优先使用客户端通过正式认证接口发布的私有委托授权，客户端退出即失效；不读取浏览器文件。独立登录保存在 ~/.baton/cli-session.json；0600/目录0700，新登录会话默认不过期，主动退出或撤销后失效；" +
    "可用--session-file隔离。切勿把会话交给不可信Agent。"
};
