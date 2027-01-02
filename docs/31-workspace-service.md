# 工作空间服务与手机客户端

聊天和协作消息以原文传输。桌面与手机在 Markdown 渲染时保留重复的主机端口日志行，不修改原始消息。

手机端任务协作消息在正文标注点名成员，标题不再重复接收方，服务仍保留路由字段。输入框圆角底色跟随已选成员的 UTF-16 范围，不向消息插入排版字符。Android 折行时按行绘制，删除末尾点名后仍保留前面成员的投递范围。

群聊点名不限制次数，移动端保留停止执行入口。

手机沟通与任务协作只在消息头展示发送者、时间和已有控制台入口，序号和回复关系仍供查询使用。最新一条位于倒序列表的零偏移处。进入时不追滚，不自动翻旧页。拿到 Run ID 后并行读取任务运行状态与协作记录。

手机任务「文件 → 变更」默认只显示顶层目录和根目录文件。刷新和切换页签保留手动展开的目录。

手机会话列表和群聊详情按服务返回顺序预览前四位成员，完整成员列表不受影响。

Android 启动器图标在 Expo 预构建时为彩色、单色前景各增加 2% 的四边内距，iOS 和启动页保持原样。

群聊记录的 sequence 在同一会话内跨设备一致。当前群成员可回看入群前记录，话题各自编号。

所有客户端由工作空间 Server 校验身份与业务权限。手机直连暴露的 Server 地址使用账号密码，经公网 Relay 使用扫码邀请；Relay 在两端间转发加密流。Server 在原生登录或邀请兑换时返回 `token`、`refreshToken`、`refreshAt`、`expiresAt`（Unix 毫秒）。手机每 3 天调用同一 Server 的 `POST /refresh`，离线后在回到前台或下次请求时补刷新。访问 token 在刷新后被替换；重复续期可取回同一周期的凭据。两个凭据的绝对期限均为登录后 90 天。退出、移除设备或重置账号可提前撤销。无有效凭据时须重新登录或扫码。

每个 Baton 服务实例拥有一个工作空间和一份业务数据库。云端由多个人类账号共用，本地使用 human_operator。手机和桌面浏览器使用相同的工作空间界面和 API。Electron 的原有管理接口仍受本机认证保护。网络接口逐操作授权，任务和自动化默认只对创建者可见，可指定负责人、协作者和只读成员。自动化运行继承定义的访问权限。私聊按用户和员工隔离。工作空间成员属于同一信任团队，Agent 使用实例运行账户的操作系统权限，部署应使用专用操作系统账号和工作目录。

手机和 Mac 可通过显式 HTTP 或 HTTPS 地址登录工作空间，HTTPS 可使用受信任的域名证书。Mac 托管的服务使用管理员账号登录，每次登录建立可撤销的设备会话。自建 Relay 支持局域网 HTTP 和公网 HTTPS 接入，每台手机与签发邀请的服务端建立独立的加密通道。原有 SSH 远程转发仍可单独配置。每个实例独享工作目录。部署步骤见本文的[独立运行服务](#独立运行服务)。

| 部署 | 登录 | 手机路径 |
| --- | --- | --- |
| 本地单账号 | 工作空间地址和管理员账号 | iOS / Android → 局域网 HTTP，或经公网 HTTPS 反向代理 → Baton |
| 云端多人 | 每人独立账号 | iOS / Android 或桌面 → HTTP 或 HTTPS → Baton |

需要验收或回复的普通任务仅进入有处理权限成员的待办。任一成员提交验收后，所有成员看到相同的结果和实际处理人。自动化异常按定义当前的成员权限展示。手机发送消息、创建任务和手动触发支持断线后重发。云端成员管理和共享资源配置由主机运营者执行。Relay 无需知道任务、账号或工作空间，HTTP 与 HTTPS Relay 的连接方式见下文。手机客户端的构建与安装见 [apps/mobile](../apps/mobile/README.md)。手机「更多」用单列等尺寸卡片打开当前工作空间的数字员工、工作流和扩展中心，右上角齿轮打开设置。「设置」区分本机偏好与只读 Mac 配置。不新增设置写入权限。

手机在连接失败时显示系统错误，并允许用户在同一地址重新连接。使用 HTTPS 时，已登录的手机重连时校验登录时确认的服务器证书。

配对网关先校验设备范围和可访问路由，随后校验字段形状，最后交由 Store 检查业务权限。只读成员不得通过任务、自动化或协作写操作修改资源。

## 独立运行服务

在项目根目录使用 Node.js 22.12 或更高版本，并为每个实例指定独立的私有目录。以下单管理员示例在本机回环地址监听。供局域网设备连接时，将 origin 换成服务器可达的内网地址，并按需指定监听 IP。

```sh
npm ci
npm run workspace -- init /srv/baton/local local http://127.0.0.1:9582 9582 127.0.0.1
npm run workspace -- operator /srv/baton/local operator < /private/operator-password
npm run workspace -- serve /srv/baton/local
```

云端多人模式需要为对外域名配置 DNS 和入站端口。以下示例由 Baton 终止 TLS。初始化后，在实例的 `workspace-service.json` 中将 `cert` 和 `key` 指向该域名的受信任证书链和私钥，再启动服务。

```sh
npm run workspace -- init /srv/baton/cloud cloud https://baton.example:9582 9582 0.0.0.0
npm run workspace -- member /srv/baton/cloud alice < /private/alice-password
npm run workspace -- operator /srv/baton/cloud operator < /private/operator-password
npm run workspace -- serve /srv/baton/cloud
```

使用 `member` 为其他成员创建账号。实例所在主机的管理员通过 CLI 管理运行环境与共享员工目录，每次调用使用该实例的端点和会话文件。

```sh
baton --endpoint-file /srv/baton/cloud/desktop-endpoint.json --session-file /srv/baton/cloud/cli-session.json auth login --username operator
baton --endpoint-file /srv/baton/cloud/desktop-endpoint.json --session-file /srv/baton/cloud/cli-session.json agents list
```

使用 `npm run workspace -- devices DIR` 查看设备，使用 `npm run workspace -- revoke DIR DEVICE_ID` 撤销授权。

共享员工目录支持 `agents list --team ID_OR_NAME` 和 `--team none`，与角色、搜索、状态组合后由同一工作空间服务去重分页。CLI 可用 `--status all|active|inactive` 表达员工状态。桌面团队下拉、CLI 与网关 HTTP 使用相同 `team` 查询契约；该能力不扩大设备访问范围，也不表示手机界面新增了编辑操作。

## Docker 部署独立 Server

以下命令从仓库根目录执行。Server 的构建上下文为仓库根，Relay 的上下文为 `relay/`。Server 使用 Node 24、生产依赖、Git、OpenSSH 客户端和 OpenSSL，以 `node` 用户运行。它通过原有 `workspace-admin.mjs` 启动，无需 Electron。工作空间、SQLite、授权、密钥和运行时资料保存在持久卷中。需要运行具体 AI 员工时，请在派生镜像安装所选 Provider CLI，并使用该实例的账号完成登录。

```bash
docker build -f server/Dockerfile -t baton-workspace .
docker build -f relay/Dockerfile -t baton-relay relay
```

### HTTP 单管理员工作空间

以下示例使用 Bash。把 `WORKSPACE_ORIGIN` 改成客户端实际填写的协议、主机和端口。Server 校验 Host，示例将宿主 9582 端口映射至容器 9582。HTTP 会明文传输登录信息，适合可信内网。

```bash
WORKSPACE_ORIGIN=http://192.168.1.20:9582
INSTANCE=/home/node/.baton
docker volume create baton-data
docker run --rm -v baton-data:/home/node baton-workspace\
  init "$INSTANCE" local "$WORKSPACE_ORIGIN" 9582 0.0.0.0
read -rsp '新管理员密码（10–128 字符）: ' BATON_NEW_PASSWORD; echo
printf '%s\n' "$BATON_NEW_PASSWORD" | docker run --rm -i -v baton-data:/home/node\
  baton-workspace operator "$INSTANCE" operator
unset BATON_NEW_PASSWORD
docker run -d --name baton-server -p 9582:9582 -v baton-data:/home/node baton-workspace
curl --fail "$WORKSPACE_ORIGIN/healthz"
```

`init` 和 `operator` 仅在新卷执行一次。重新创建容器时继续挂载同一个卷。目录中的会话文件、业务数据和 Relay 私钥均应保持私有。更换容器后，主机管理员 CLI 需要针对新的回环端点重新登录；工作空间设备授权保存在卷中。

### HTTPS 与多人工作空间

准备域名证书链和私钥到专用宿主目录，如 `/srv/baton/workspace-tls/{fullchain.pem,privkey.pem}`。给专用证书组目录读取、遍历及文件读取权限，容器通过补充组读取挂载，权限与续期方法见 [Relay 证书部署](../relay/README.md#docker-部署与证书)。以下例子使用单独的数据卷和宿主端口，可与上面的 HTTP 示例同时运行。

```bash
INSTANCE=/home/node/.baton
TLS_DIR=/srv/baton/workspace-tls
TLS_GID=$(stat -c %g "$TLS_DIR")
docker volume create baton-secure-data
docker run --rm --group-add "$TLS_GID" -v baton-secure-data:/home/node -v "$TLS_DIR:/tls:ro"\
  baton-workspace init "$INSTANCE" local https://workspace.example.com:9444 9582 0.0.0.0 /tls/fullchain.pem /tls/privkey.pem
read -rsp '新管理员密码（10–128 字符）: ' BATON_NEW_PASSWORD; echo
printf '%s\n' "$BATON_NEW_PASSWORD" | docker run --rm -i -v baton-secure-data:/home/node baton-workspace operator "$INSTANCE" operator
unset BATON_NEW_PASSWORD
docker run -d --name baton-secure -p 9444:9582 --group-add "$TLS_GID"\
  -v baton-secure-data:/home/node -v "$TLS_DIR:/tls:ro" baton-workspace
curl --fail https://workspace.example.com:9444/healthz
```

多人服务将初始化模式设为 `cloud`，用 `member DIR NAME` 从 stdin 读取各成员密码。成员通过工作空间地址直接登录，主机管理使用独立的 `operator` 账号。账号级 Relay 配对目前用于 `local` 单管理员模式。云端成员、手机和外部浏览器均无 Relay 管理权限。

### 无图形界面接入 Relay

Server 启动和每次开启远程访问时，优先读取实例目录的 setting.json（Mac 正式版为 ~/.baton/setting.json，测试版为 ~/.baton-bate/setting.json）。示例：`{"env":{"BATON_RELAY_URL":"https://relay.example.com"}}`。文件或此键缺失时读取同名进程环境变量，Docker 可用 --env-file 注入。显式配置空字符串可关闭 Relay。在运行中的单管理员 Server 容器内登录。CLI 通过容器内随机回环端口访问现有授权 API，宿主只发布工作空间网关端口。首次运行 `status` 可查看 Server 公钥指纹。

```bash
INSTANCE=/home/node/.baton
docker exec -it baton-server node cli/main.mjs --endpoint-file "$INSTANCE/desktop-endpoint.json"\
  --session-file "$INSTANCE/cli-session.json" auth login --username operator
docker exec baton-server node server/workspace-admin.mjs relay "$INSTANCE" status
# registered 为 true 后签发邀请。完整 link 是一次性凭据，请私下传给手机。
docker exec baton-server node server/workspace-admin.mjs relay "$INSTANCE" invite
```

手机可从系统打开邀请链接，或在登录页扫描二维码。`status` 返回已配对的设备；`remove CHANNEL` 移除指定设备，同时使该设备的 access token 与 refresh token 失效。多个独立 Server 使用自己的卷与接入指纹，可以连接同一 Relay。测试 CA 可通过只读挂载和 `NODE_EXTRA_CA_CERTS=/path/to/ca.pem` 交给 Server；公网使用系统受信任的证书。

## 手机客户端（apps/mobile：iPhone 与 Android）

协作消息按实际选择提交 `recipientAgentId` 或 `replyToMessageId`。两项省略时由当前 Run 的经理接收。

手机在直连和 Relay 下共用认证文件请求。媒体下载进度按请求标识报告，下载完成后播放器打开应用缓存 URI。工作文件和历史快照的媒体接口见 [预览契约](13-local-artifact-rendering.md#当前文件与历史快照的音视频预览)。

手机任务目录、执行摘要和系统重试事件按设备时区与界面语言显示重试时间，跨天附日期。任务成员显示对应投递的等待次数，沟通消息按接收人显示等待状态。手机创建任务时通过流程模板选择器指定工作流，无需请求模板节点详情。任务列表不展示工作流节点，任务详情独立读取本次执行的 workflowNodeStatuses 并展示节点去向。

手机待验收详情显示本次经理总结报告，文件页按需加载历史版本。

待验收时默认发送咨询，回执只提示「消息已发送」。普通答疑保留验收，直接收件人可按用户明确要求恢复工作。恢复执行按钮只在暂停后显示。

手机任务列表使用搜索、快捷分组和任务状态筛选。iOS 和 Android 与桌面共用 backlog 草稿状态，全部和搜索包含未归档草稿。点按未归档且没有执行记录的草稿直接进入编辑页，编辑页读取完整任务并复核编辑条件。保存草稿只创建 Task，编辑沿用原 ID，显式启动才请求 Run。Android 的沟通与协作记录使用系统 IME Insets 计算输入区的实际遮挡，测量视图不参与触摸命中。点击发送后，手机立即清空已提交的草稿并在记录中展示「发送中…」。提交接口确认后立即清除发送状态，历史和任务状态在后台刷新。提交未确认时保留正文和附件，可恢复草稿或重试原请求；刷新到同一请求的历史记录后只显示一条消息。

登录页在登录按钮下方选择工作空间，可在弹窗中保存 Mac 的局域网或公网地址。下拉列表用无凭据的 GET /healthz 检查 Baton 工作空间服务；每次登录只进入所选的一个空间。首次连接自签名证书时先核对指纹。成功后钥匙串（Android 为 Keystore 加密存储，不进入系统备份）分开保存各空间的设备授权及当前选择。切换前用目标空间自己的凭据访问认证后的 shell，失败保留当前选择。退出或移除只处理所选登录。手机在「更多」顶部管理登录，添加时直接进入支持扫码的登录页。macOS 本地工作空间默认显示「主机名 - baton」，自定义名称优先。

本机工作空间的网关验证同一管理员密码。设备会话关联账号及凭据版本，管理员重置凭据后旧授权失效。配置写入受设备范围约束，云端成员按资源授权。设备列表仅列出当前账号有效会话。Relay 设备显示手机自报的局域网 IP（配对请求与 `X-Baton-Address` 头，经加密通道），手机未上报时回落到 Relay 观测的对端地址；同一设备证书密钥重新配对会替换旧通道，不重复列出。

Android 与 iPhone 是同一套 React Native 代码、同一网关协议和同一组功能。原生传输模块 `apps/mobile/modules/baton-transport` 在 Android 上用 OkHttp 实现与 iOS 相同的契约：自签名证书按叶证书 SHA-256 指纹固定（固定的主机不再匹配主机名），未固定的主机使用系统信任库；登录总是新建 TLS 连接；不跟随重定向、不保存 Cookie；SSE 分帧、附件上传下载、不可变缓存和 `CODE: detail` 错误码一致。显式 http:// 地址所需的明文网络由该模块的清单开启，等同 iOS 的 NSAllowsArbitraryLoads；应用只申请相机和网络权限。导航栏按钮、菜单、操作列表、重命名输入和图片缩放分别使用各平台的系统控件，系统返回键等同导航栏返回；设备列表显示系统设置中的设备名称。

手机控制台与 Mac 共用 `client/console-projections.mjs` 投影：调用卡片、提示词快照、连续 Read 合并、Edit 差异、Shell 终端块、纯文本正文与思考内容一致；手机工作目录与 Git 变更共用可折叠目录树，工作目录按需加载子目录，两者均在页签下方独立横向滚动；任务详情可增删成员（与沟通群成员管理相同，执行中或有待交接的员工与当前项目经理不可移除）；自动化详情以自动化标题为页面标题，布局与任务详情一致。

任务中心与 Mac 对齐：置顶任务排最前并带图钉标记，长按列表任务后可在右上角移动、置顶或取消置顶，任务详情不再提供置顶操作（`POST /api/tasks/:id/pin|unpin`，自动化与归档任务除外）。协作记录、控制台和沟通消息向上滚到顶部会自动加载更早历史（`onStartReached`），顶部只显示加载状态，不需点击，并保留当前阅读位置。应用图标按平台与系统外观切换：Android 自适应图标（前景 + 背景色 + 主题剪影）适配 Android 16/17 及以上的形状裁切与 Material You 取色；iOS 显式提供深色项（沿用原稿）阻止系统自动压暗产生黑边，另提供着色剪影随用户选择的着色取色；深色启动页只显示字形，不出现白卡片贴黑底。派生图由 `assets/icon.png` 反解边缘后生成，任何底色上都没有白边或黑边。

## 工作空间目录与实时连接

实时事件不回放。手机收到 ready、桌面收到 open（含首次）以及回到前台时，客户端补读当前页面和未读数据。桌面窗口聚焦或网络恢复也触发补读。已有读取在途时合并后续更新。手机常规列表读取、工作空间探测和实时连接在临时网络故障后分别等待 1、2、4 秒重试，期间保留已有内容并显示正在连接。连续三次重试失败后提示离线，前台实时连接每 15 秒再试。登录失效和证书变化保留各自提示，发送消息不参与网络重试。Android 在原生传输层禁止自动重放写请求。沟通和协作发送回执丢失时补查已有消息的 clientRequestId，已确认则不报发送失败。服务端幂等校验保持不变。

Mac 登录时可选择本机或已保存的外部地址。两端登录页均可在登录按钮下方添加或移除保存的地址。收起时只显示当前选择，展开后才有「添加工作空间」。Mac 本机项显示系统机器名及「(本机)」，外部地址显示 URL；小圆点显示连接状态，检测中为灰色，可用为绿色，失败或未就绪为红色。移除当前地址后，Mac 回到本机，iPhone 选择剩余首项或清空选择。省略协议优先使用 HTTPS；手机添加未写协议的私网 IP 或 .local 名称时，若 TLS 不通且 Mac 的 HTTP 9582 端口返回 Baton 健康响应，则展示完整 HTTP 地址待用户再次确认。明确填写 http:// 则使用明文 HTTP，密码及会话信息不受传输加密保护。Mac 自动创建的工作空间使用 HTTP，桌面本机连接使用回环 HTTP。公网由 Lucky 等路由终止 HTTPS，以 HTTP 转发到内网端口并保留原始 Host。在 workspace-service.json 中用 origin 指定监听地址，用 accessOrigin 登记公网 HTTPS 地址；浏览器同源检查、Cookie 与设备信息会使用对应入口的协议。外部登录使用独立沙箱窗口，主机管理接口仅在本机生效。设置页展示当前机器、空间和登录设备的 IP，本机额外提供工作目录、后台服务开关和清除数据。

Mac 的登录选择器和本机设置都显示 workspace-service.json 的 origin（工作空间服务端地址）。回环控制端口仅用于桌面内部连接。远端设置返回当前访问的登记地址。登录请求体上限为 8 KiB，同时最多进行 4 次密码校验。每个来源 IP 在 10 分钟内登录失败 20 次后暂停登录 10 分钟。同一账号和来源 IP 在 24 小时内累计失败 20 次后，从第 20 次失败起封禁该组合 24 小时。封禁保存在访问库中，重启后继续生效。封禁前成功登录会清空该组合的失败计数。封禁期内继续尝试不会延长封禁。HTTP 429 的 `Retry-After` 提供剩余秒数。已认证会话与健康查询仍可用。

反向代理应覆盖 `X-Forwarded-For` 或把真实客户端地址追加到最后一项。若直接连接 Baton 的是反向代理，在 `workspace-service.json` 的可选 `trustedProxyAddresses` 数组中填写该代理连接 Baton 时的实际来源 IP。Baton 只采信列表内代理提供的最后一跳。未配置时使用 TCP 对端地址。Docker 的发布地址与实际回源来源 IP 可能不同，部署时按实际来源核对。远端错误只显示网关定义的公开消息。

已认证的 Mac 和已登录设备使用 `GET /api/workspace/events`。连接就绪后，`workspace-change` 按批次通知任务、沟通、自动化及两类控制台发生变化；客户端通过各自的已授权分页接口补读。Mac 可用 `runId` 在同一连接订阅当前运行的详细事件。心跳持续校验会话，设备撤销、退出和应用切入后台都会结束相应订阅。旧 Run 流仍服务已有调用者。

## 手机通过 Relay 访问 Mac

局域网 Relay 可以配置 `protocol: "http"`，Mac 上填写带协议的地址，如 `http://192.168.1.10:9583`。二维码携带连接协议；iOS 和 Android 在两种入口上均验证签发 Mac 的指纹。

在 Mac 的「设置 → 工作空间」页面的「远程访问」区块中配置，不再跳转独立页面。区块显示 Relay 连接状态、签发账号和可复制的 Mac 接入指纹。连接 Relay 后，每次「添加手机」都会在页内生成独立邀请：二维码、可复制的配对地址和十分钟倒计时；「刷新二维码」随时生成新码（旧码作废），倒计时耗尽前可主动刷新避免扫到过期码；配对地址点击即全选，「复制地址」在异步剪贴板被拒时回退到选区复制。配对成功后可直接「不是我，移除」，过期后可重新生成。「经 Relay 配对的手机」列表可核对和移除已配对的手机（移除前二次确认），被移除的手机显示「此设备的授权已失效」并引导重新配对，不会误报 Mac 离线。手机使用登录页右侧的扫码图标完成端到端配对；手机端按服务器响应区分提示：410 提示二维码已过期或已使用、请重新生成，其他失败带上 Mac 返回的原因或底层连接错误，不再只显示笼统的「无法建立配对连接」。配置、有效期、撤销及通信协议见 [Relay 部署说明](../relay/README.md)。

配对手机与远程桌面设备可通过 GET /api/settings/storage 读取用量。POST /api/settings/storage/clean 仅本机管理员会话可用，网关拒绝设备提交。

认证设备读取任务 workspace 的 taskUsage 可获得本任务跨 Run 累计的 Token、费用和覆盖率。手机任务详情显示同一份摘要；设置报表通过 GET /api/usage 读取。

## 手机设备推送注册

直连网关传入已认证设备的 source=direct、设备 ID 与 scope；Relay 在双向 TLS 与通道会话通过认证后传入 source=relay 与通道 ID。业务 API 只用这些身份处理当前手机的注册。PUT /api/devices/current/push 仅接受 platform 和 token；DELETE 使用空对象。桌面会话及请求体设备 ID 均被拒绝。两种设备都可读取 GET /api/settings/notifications。共享偏好更新限于本机，平台推送凭据采用本机文件。手机推送是构建期可选项（`app.config.js` 的 `BATON_MOBILE_PUSH`，默认关），个人 Apple 团队因此无需 Push Notifications 能力即可签名。[通知投递 ADR](34-push-notifications.md)

初始化工作空间会在实例根的 `workspace-tls-<随机后缀>/` 保存服务配置，使用生成的证书时也在此保存证书与私钥。存储扫描按目录前缀识别并跳过其中的内容。

Android Relay 设备的私钥保存在 Android Keystore。密钥允许 SHA-256 和原始 ECDSA 签名，使系统 TLS 能直接签署已计算的握手摘要。

客户端提交的字段与生成类型见[共享输入契约](02-system-architecture.md#手机端类型生成与一致性检查)。

已认证手机可通过现有工作空间 SSE 接收实时关注事项。直连与 Relay 共享 `attention` 事件；每次发送前校验设备会话，重连时不重放通知。手机忽略该事件，不弹出前台横幅。工作空间变更仍触发数据刷新。

手机任务概要以「Token 用量」属性展示紧凑总量与美元费用，取当前任务跨 Run 的服务端统计。

工作空间插件目录沿用已认证的 GET /api/runtime/marketplace。online=true 查询公共目录。单项安装沿用已有 POST 的权限和事务。

工作文件内容响应可附带 htmlPreview 静态文档或 flowcharts 图片，移动客户端复用相同预览数据。

移动工作空间的当前文件阅读器同样以图标切换 Markdown 和 HTML 的原文与预览，复用文件内容响应。

iOS 和 Android 在任务控制台、任务成员列表和沟通控制台用红色方形按钮终止指定员工的本次执行。群聊中可从各员工的「正在回复」行打开对应控制台。终止目标取自工作空间的当前执行状态；浏览历史执行时仅可查看记录。
任务消息接口接受 recipientAgentIds，验证本 Run 内全部成员后，在同一事务中保存原文与各成员投递。

工作空间只向配置客户端返回已设置的环境变量名。变量值保存在该工作空间的私有配置清单内。

## 任务项目与桌面导航

普通任务可通过认证后的工作空间接口关联项目。项目和计数按工作空间隔离，自动化不参与。切换项目不切换工作空间或凭据。

手机按工作空间缓存项目及待处理数。直连与 Relay 均允许已认证的设备使用 GET/POST /api/projects、PUT /api/projects/:id 和 POST /api/project-tasks，禁止删除项目，任务创建可带 projectId 或 newProject。工作空间间不共享项目选择。手机端项目和状态筛选可组合使用，已归档任务仍由任务列表接口按 archived、project 和 search 查询。长按任务多选后沿用批量移动接口。多选置顶按任务逐项提交，仅保留失败项供重试。

手机配对凭据不能访问员工的记忆管理接口。此限制同时覆盖列表、搜索、更正与删除，常规员工资料不包含记忆正文。

已配对的本机移动端通过原有认证路径使用群聊话题、成员点名和任务来源。云端共享接口仍按资源授权，不因来源关联自动共享任务或话题。

共享工具发现契约包含本机 OAuth 操作，远程工作区请求不得触发或清除宿主浏览器授权。手机端仅可按权限读取工具。

公共 MCP 目录使用 `GET /api/runtime/mcp-marketplace?online=true`。安装使用本机管理接口 `POST /api/runtime/mcp-marketplace/import`，移动工作区不新增写权限。

手机和 Mac 使用完整项目目录计算显示色，再过滤和分组。接口保留项目原始颜色，不接收客户端显示色。

手机长按任务后松手保留选择，点击其他任务可增减选择，右上角可批量移动或置顶。iOS 的搜索栏和筛选栏位于原生导航栏下方，四个主页面沿用原生标题栏自带的下间距，避免重复留白。

手机通过已认证的 GET /api/runs/:runId/working-directory/git?path=DIR 独立加载可见目录的分支标识。前台展示期间约每 5 秒复查仓库，退出页面后停止。

移动客户端的页面查询按工作空间区分，未聚焦页面停止页面轮询，相关变更使旧查询失效。重新进入时先显示已有数据，首次请求只在对应区域显示骨架。文件目录与变更保留 5 秒新鲜期，Git 标签单独探测。阅读状态按 Run 隔离，离开后可回收，不与未发送草稿共用生命周期。

手机答题卡提交成功后，按服务端回执中的消息 ID 将答复合入当前工作空间、本次执行的协作缓存，清除对应待答项。仅当回执确认已恢复执行且没有其他待答人类问题时，才将等待澄清更新为进行中。后台继续核对运行状态和分页记录，重新进入页面可直接读取已确认的答复。

手机任务协作页标题紧邻返回按钮，单行尾部省略，状态紧随其后。右上角仅保留文件与详情，终止执行位于详情底部并保留确认弹窗。确认完成、继续和重试按原条件固定在输入框上方，随键盘上移。操作区与澄清答题卡共享浅深色背景和边框，任务失败原因与重试请求错误在区内显示。重试返回错误时只将该区滚到顶部，不改变协作记录的阅读位置。协作记录的加载占位独立于倒序消息列表。批量澄清复用共享 `clarificationConversationRecords`，同批问题与整批答复各显示为一条记录；等待卡片采用暖色容器、白色题目卡和按宽度换行的选项，底层一次请求保存整批答案，共用一个幂等键。 Android 答题卡单行输入框的提示与答复文字垂直居中，普通协作输入框仍支持多行。

手机保存任务成员时保留当前选择列表，直到退出编辑页。工作空间推送仍可更新任务缓存。保存成功只使本次运行、任务详情和任务列表失效，已离开编辑页时不重复返回。

## 手机崩溃诊断

已认证手机通过直连或 Relay 调用 POST `/api/devices/current/crashes`，JSON 上限 8192 字节。字段为安装标识 installationId、报告 id、platform、version、reason 和 actions。仅接受匹配本机安装标识的报告。响应 200 返回同一 id 后清理本机记录。接收端在控制目录 mobile-crashes.json 原子保存最近 100 份，在此窗口按 id 去重。仅供本机诊断，无 CLI 管理操作。

手机通常保存最多 120 组记录，全部待发时另留 1 组给当前会话（合计最多 9,226,492 字节），每组 24 个循环覆盖的分片，每片 96 行，每行最多 32 字节，加上归属信息和异常标记总计小于 10,000,000 字节。优先清理普通会话。仅在已有待发报告超过 120 份时清理最旧的超额部分。仅上传最近 96 条时间、进入页面或触摸事件及固定页面类别，不记录输入、请求正文、坐标或错误消息。异步写入可能损失最后一个刷新周期的操作。

Android 未捕获异常的 `reason` 包含发生时间（`at`，设备 Unix 毫秒）、页面代号（`page`）、异常类别和有限栈帧。最近 10 秒内的成员保存阶段及距异常的毫秒数单独记录在 `last`，页面跳转后仍可区分保存中（`task.members.saving`）、服务端已响应成功（`task.members.saved`）和保存失败（`task.members.failed`）。出现 Fabric 插入异常时提取子视图与父视图的临时数字标识、可解析的类型及从零开始的位置。若子视图仍挂在原父视图上，会标记 `kind:child_already_attached`。不上传原始异常消息、业务标识或页面参数。

原配对会话恢复时自动在后台补报，失败后在回到前台或两分钟定时检查时再试。解除配对后不会将旧报告交给新配对。未绑定工作空间、捕获器初始化前、系统强杀、内存耗尽及底层信号崩溃均不保证捕获。

JS 致命错误在写入标记和补报时只保留固定错误类别。字符串堆栈无法可靠区分输入文本和栈帧，因此旧标记中的行列号也会在发送前移除。iOS 仅保留 NSInvalidArgumentException、NSRangeException、NSInternalInconsistencyException、NSGenericException，其他名称统一记为 NSException。标记最多 1,500 字节。服务端同时校验类别和长度，拒绝任意自定义 iOS 异常名。

手机将时间限制为 13 位非负毫秒数字，短时间戳补零，清理时也统计旧格式文件。目录或归属信息初始化失败可在前台事件或定时检查时恢复。已取消的初始化不再申请新槽位。读取失败的操作分片、空行或残缺行不会进入 actions，归属和异常标记仍必须可读，没有有效操作时仍提交异常标记和空数组。

手机沟通的空态提示随消息列表显示，输入草稿时保持正向。首条消息发送后沿用原有倒序列表与历史翻页行为。

Runtime 版本检查与升级作用于当前连接的服务主机。桌面工作空间沿用认证权限，手机不提供升级入口。

手机以只读方式读取已安装 Runtime 的 update-status。协作图片引用先解析为本次运行的工作目录或 Trace 输出路径，再由已认证的工作区文件接口提供；不把凭据发送到外部图片地址。发送请求失去响应时，按 clientRequestId 核对协作记录，界面不回显连接地址。

手机普通任务表单沿用协作输入框的相册与文件选择器。在保存草稿或创建并开始时，先向 `POST /api/tasks/attachments?name=...` 发送二进制内容，再将返回的 ID 按顺序传给任务写入接口。编辑时从 `GET /api/tasks/:taskId/attachments/:attachmentId` 读取缩略图。设备认证和工作空间隔离要求不变。

### 工作空间的远程访问开关

本机管理员登录后可通过设置切换 Relay。GET `/api/account/relay` 返回布尔字段 `enabled`。PATCH 同一路径接收 `{"enabled":false}` 或 `{"enabled":true}`，返回更新后的状态。远程会话和云端工作空间不能修改。开关表示是否允许连接，连接成功仍需检查 `online` 和 `registered`。

首次使用沿用现有地址配置，有地址时自动启用，未配置时默认收起。修改地址后关闭再开启即可重读，无需重启后台。地址缺失或格式错误时显示提示，不继续使用旧地址。读取状态不会触发重读。关闭立即停止连接与重连，废止该实例未兑换的邀请并收起详情。已有设备的授权按原有效期保留。开关状态记录在实例 relay-access.sqlite，重启及状态查询不会重新开启。局域网和 SSH 转发独立运行。

Android、iOS 的创建任务记录使用同一 Markdown 渲染器。右对齐气泡按列表内容测量宽度，编号与正文分别排版，正文按剩余宽度折行。

手机列表用固定断连提示替代 NETWORK 和 TRANSPORT 的底层异常，保留证书变化与服务端错误的原有说明。

移动设置使用服务端 Runtime 目录和桌面同源图标，展示宿主机的 CLI 状态。手机不执行原生 CLI。

Baton(Bate) 的局域网直连端口为 9584，正式版默认使用 9582 并保留已有配置。手机添加测试版请使用测试版显示的完整地址或其独立配对码。

已认证的 POST `/api/markdown/flowcharts` 接收 `blocks` 数组，每项含字符串 `language` 和 `code`。响应 `flowcharts` 复用文件预览的 code、uri、ratio 格式。此接口只做预览，不写消息或任务，也不改变 CLI。

流程图响应仍使用 code、uri 和 ratio。一个 SVG 内含深浅两套配色，客户端切换外观时复用原图。
