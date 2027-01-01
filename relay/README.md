# Baton Relay

已配对手机的业务 API 通过同一 HTTP 契约返回 400 和公开的 `{error, field}`。退出请求也须通过空对象契约，字段有误时保留当前设备连接。

Relay 为不能接受公网入站连接的 Mac 提供手机访问入口。两台 Mac 可以同时连接同一地址，每次成功配对都会创建属于签发账号和手机密钥的独立通道。[配对时序与设计](DESIGN.md)

## 部署

Relay 镜像内置 HTTP 配置，默认监听 TCP 9583，工作空间 Server 默认监听 TCP 9582。从仓库根目录构建并运行局域网 Relay：

```sh
docker build -t baton-relay:local -f relay/Dockerfile relay
docker run -d --name baton-relay --restart unless-stopped -p 9583:9583 baton-relay:local
```

在 Server 实例目录的 setting.json 中设置 env.BATON_RELAY_URL，例如 `http://<局域网 IP>:9583`。要覆盖监听配置，可挂载自己的 JSON 到 `/etc/baton-relay/relay.json`。

在公网主机上准备 Node.js 22.12 或更新版本、一个域名与受手机系统信任的 HTTPS 证书。保存完整证书链和私钥，限制服务账户读取私钥。手机和 Mac 均需要连通这个 TCP 端口。反向代理可终止 TLS，向同一台 Relay 转发 HTTP/1.1 请求，保留 Connection 和 Upgrade 头。

公网主机只需复制 `relay/` 目录和下方配置，无需安装 npm 依赖。从该目录的上一级运行以下命令。配置中的证书路径建议使用绝对路径。

```json
{
  "bind": "0.0.0.0",
  "port": 9583,
  "cert": "/etc/baton-relay/fullchain.pem",
  "key": "/etc/baton-relay/privkey.pem"
}
```

```sh
node relay/server.mjs /etc/baton-relay/relay.json
```

局域网可以在独立端口启动 HTTP Relay。例如将下面的内容保存为 `relay-http.json`，运行 `node relay/server.mjs relay-http.json`，Server 的 BATON_RELAY_URL 设置为 `http://<Mac 的局域网 IP>:9583`。使用 Docker 时把宿主的局域网地址和端口映射到容器的 9583。每个监听实例选用一种协议。

```json
{"protocol":"http","bind":"0.0.0.0","port":9583}
```

HTTP 模式省去 Relay 的外层证书。局域网上能观察到 CONNECT 路由和连接时序。手机仍会在隧道中校验二维码里的 Mac 公钥指纹，Mac 校验手机设备证书和访问令牌。Mac 控制连接和数据接入连接使用其现有 P-256 私钥签署 Relay 的一次性挑战，以识别路由所有者。公网入口继续使用 HTTPS。

1. 在 Server 实例目录（Mac 正式版为 `~/.baton`，测试版为 `~/.baton-bate`）的 `setting.json` 中写入 `{"env":{"BATON_RELAY_URL":"https://relay.example.com"}}`，打开「远程访问」。若已开启，关闭再开启即可读取新地址。未配置该键时读取 BATON_RELAY_URL 进程环境变量，Docker 可用 --env-file 传入。
2. 浏览器打开 Relay 首页或 /healthz，应收到 HTTP 200 和 status=ready。Server 与手机通过 GET /tunnel/… 升级为 baton-tunnel。代理需支持双向流、保留 Upgrade 并使用 HTTP/1.1。
3. 在 Mac 工作空间设置查看连接状态。Server 每 25 秒发送心跳，超时后自动重连。点击「配对设备」，用手机扫描一次性二维码或打开配对地址。
4. 在「当前账号登录的设备」查看设备名称、接入 IP 和方式。手机在配对和后续请求中经加密通道上报自己的局域网 IP（`/relay/redeem` 的 `address` 字段与 `X-Baton-Address` 请求头），列表优先显示该值；手机未上报时回落到 Relay 记录的对端 IP（Docker 桥接部署下是网关地址，经反向代理时是代理地址）。同一台手机（同一设备证书密钥）重新配对会替换旧通道，旧凭据立即失效，列表不重复。移除设备会撤销访问凭据和刷新凭据。

首次配对前，持有完整有效邀请的设备能够兑换它。请通过受信方式传递二维码或地址。配对服务使用单管理员工作空间账号，支持 Mac 桌面及无图形界面的独立 Server。浏览器直接登录时使用工作空间地址。

Mac 使用命名曲线 P-256 编码接入证书。早期 macOS 测试版可能把曲线参数完整写进证书，导致桌面端读取远程访问状态失败。升级后首次使用时会保留原私钥并重新签发这类证书。使用旧指纹的手机需要重新扫码。

## Docker 部署与证书

Baton 的 Relay 公网入口使用 HTTPS/TLS 1.3。Mac、iOS 和 Android 直接连接工作空间 Server 时可显式使用 HTTP 或 HTTPS。独立 Server 的构建、初始化、账号和容器内配对命令见[工作空间部署](../docs/31-workspace-service.md#docker-部署独立-server)。

证书签给客户端填写的 Relay 域名。可以使用 Let’s Encrypt 和 Certbot。下面是 Linux 部署示例。域名的 A/AAAA 记录须指向部署入口，HTTP-01 验证需让签发机构能访问 TCP 80，Certbot 的 standalone 模式需要占用该端口。无法开放 80 时，可使用 DNS 服务商对应的 Certbot DNS 插件，通过 TXT 记录验证域名。[Let’s Encrypt 验证方式](https://letsencrypt.org/docs/challenge-types/) · [Certbot 证书与续期](https://eff-certbot.readthedocs.io/en/stable/using.html#where-are-my-certificates)

```bash
DOMAIN=relay.example.com
sudo certbot certonly --standalone -d "$DOMAIN"
sudo groupadd --system -f baton-tls
CONF=/srv/baton/relay-config
sudo install -d -o root -g baton-tls -m 0750 "$CONF"
sudo install -o root -g baton-tls -m 0640 "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" "$CONF/fullchain.pem"
sudo install -o root -g baton-tls -m 0640 "/etc/letsencrypt/live/$DOMAIN/privkey.pem" "$CONF/privkey.pem"
sudo tee "$CONF/relay.json" >/dev/null <<'JSON'
{"bind":"0.0.0.0","port":9583,"cert":"/config/fullchain.pem","key":"/config/privkey.pem"}
JSON
sudo chown root:baton-tls "$CONF/relay.json"
sudo chmod 0640 "$CONF/relay.json"
```

以下构建命令从仓库根目录执行，构建上下文只包含 Relay。将目录挂载为只读，容器用非 root 用户及专用补充组读取配置和私钥。宿主 TCP 443 映射到容器 9583；客户端填 `https://relay.example.com`。也可发布其他端口，并将端口写入 Relay 地址。

```bash
docker build -f relay/Dockerfile -t baton-relay relay
docker run -d --name baton-relay -p 443:9583 --group-add "$(getent group baton-tls | cut -d: -f3)" \
  -v "$CONF:/config:ro" baton-relay /config/relay.json
```

升级旧部署时先移除配置文件中的 `allow` 字段，再重启 Relay。Server 重新登记路由。证书续期后，在 Certbot 的 deploy hook 中重复上面的两个 `install` 命令，然后执行 `docker restart baton-relay` 以加载新证书。工作空间 Server 使用自己的受信证书时，按相同方法更新其专用证书目录并重启对应容器。

Paseo 开源 Relay 的默认监听为 `127.0.0.1:4000`，使用 HTTP/WebSocket，可自托管明文监听；其托管入口使用 `wss://relay.paseo.sh`。这些是 Paseo 的协议选项。[Paseo 官方运行配置](https://github.com/getpaseo/paseo-relay#runtime-contract) · [托管连接测试](https://github.com/getpaseo/paseo/blob/main/packages/relay/src/live-relay.e2e.test.ts)

## 已实现的连接协议

Mac 向同一个 Relay 地址建立 TLS 1.3 出站连接，以签名挑战绑定通道归属，防止其他 Server 接管同一路由。Relay 在内存中保存路由和活动连接。控制流登记路由，每个手机连接由 Mac 主动建立一条数据连接。公网无需部署工作区子域名、通配证书或额外端口。

手机向配置的 HTTP 或 HTTPS Relay 发送 CONNECT，CONNECT 目标为 `<随机路由号>.baton.invalid:443`。这个名称仅用作协议内的路由选择器，Relay 不解析 DNS，也不会按请求连接到任意主机。iOS 使用系统 CONNECT 代理接口（iOS 17+），Android 在设备内为 OkHttp 适配 CONNECT。内层使用 TLS 1.3，手机固定 Mac 的 P-256 公钥，Mac 检查手机的客户端证书、通道和访问 token。邀请凭据仅出现在配对链接与内层兑换请求中。

Mac 在控制目录的 `relay-identity/` 保存身份，在 `relay-access.sqlite` 保存账号配置、邀请摘要和设备授权。首次生成身份时使用同级临时目录 `.relay-key-<随机后缀>/`，存储面板跳过这两类目录。
Relay 只读取部署配置、证书和私钥。Relay 重启后 Mac 自动重连，按当前授权重建路由。同一 Mac 身份重连时，新控制连接立即接管旧连接（休眠或切换网络后残留的半开连接）的路由；其他 Mac 身份不能接管。部署时可直接运行协议测试。

```sh
node --test tests/relay.test.mjs
```

### 线上的字段与管理接口

| 操作 | 实现约定 |
| --- | --- |
| 生成邀请 | `baton://pair?v=1&relay=<主机及可选端口>&r=<32位十六进制>&fp=<64位十六进制>&t=<43位base64url>`。HTTP 邀请使用 v=2，relay 字段携带经过 URL 编码的完整地址。v=1 的主机字段始终使用 HTTPS。指纹是 Mac 公钥 SPKI 的 SHA-256。 |
| 管理账号 | 已登录的 Mac 会话通过 `GET /api/account/relay` 读取地址、注册及心跳状态。Server 在启动和每次开启远程访问时读取 BATON_RELAY_URL。 |
| 添加与移除手机 | `POST /api/account/relay/invites` 返回 `link`、`qr` 和 `expires`（Unix 毫秒）。管理页面读取账号接口的 `account` 显示签发人，并轮询 `devices` 查看已兑换的设备。设备列表通过 `DELETE /api/account/devices/<id>` 撤销指定设备会话。 |
| 绑定与续期 | 在端到端 TLS 中调用 `POST /relay/redeem`（`t`、`device`）。Server 返回 `channel`、账号、工作空间及令牌对。三天后客户端通过原通道 `POST /refresh`，请求体仅含 `refreshToken`；绑定通道与手机证书，返回新的访问凭据，最长 90 天后重新扫码。 |

当前客户端使用 HTTP/1.1 Upgrade 建立转发流，流内运行端到端 TLS；Relay 同时接受直接 CONNECT 请求。

[测试报告](TEST-REPORT.md) · [交互报告](INTERACTION-REPORT.md)

Mac 在内层已认证的通道上下文绑定手机推送注册，退出或撤销通道同时注销。APNs/FCM 由 Mac 服务直连。 [关注事项协议](../docs/34-push-notifications.md)
