# 桌面应用更新

## 架构决策

应用更新属于 Electron 宿主生命周期，与 Git 插件更新、Store 领域配置及 CLI 无关。采用现有 electron-builder 对应的 `electron-updater` 6.x 与显式 `semver` 依赖，复用 Squirrel.Mac 的下载校验和签名安装，不自建替换正在运行应用的脚本或系统服务。控制器为 `apps/electron/updates.mjs`，renderer 只调用有限的状态、检查、下载、安装及打开 Release 命令，不提供 URL、文件或进程参数。

## 更新渠道与交互

设置 → 更新 → 应用提供“更新渠道”：**稳定版（正式版，默认）** 与 **Beta 版（测试版）**。选择保存在配置根 `desktop-preferences.json` 的 `updateChannel`（`stable` / `beta`），缺失或无效即稳定版；只有设置 → 更新页可经关闭式 `setAppUpdateChannel` 修改。切换时控制器先保存选择，保存失败则不变；成功后清空旧候选并立即重新检查。下载或安装进行中拒绝切换。

- 稳定版：仅查询公开仓库 `dengdai68/Baton` 的 GitHub latest Release。draft/prerelease 为 true，或标签不是严格 `v?主.次.补丁` 的版本，均不参与更新。404 表示尚无正式版。
- Beta 版：读取最近 30 个公开 Release（匿名读取不含草稿），只接受 prerelease=false 的 `v主.次.补丁` 与 prerelease=true 的 `v主.次.补丁-beta.N`（N 为无前导零的正整数），按 SemVer 取最高者；标签与 prerelease 标记不一致、其他后缀一律忽略。GitHub 列表按日期排序，由客户端比较版本。
- 两个渠道都按 SemVer 比较、禁止降级，同版本正式版高于其 Beta。从 Beta 切回稳定版时保留已装测试版，直到出现更高的正式版。不读取本机 GitHub 凭据；网络错误不冒充“已是最新”。状态文字按渠道区分（测试版候选显示“发现测试版 X”），稳定版文字保持原样。

macOS 安装版启动约 20 秒后自动检查，运行期间每 6 小时检查。自动检查始终启用，设置 → 更新 → 应用保留手动检查、渠道选择、下载和安装。「自动更新」开关在 Baton 默认开启，在 Baton(Bate) 默认关闭。两者沿用相同的检查与渠道选择逻辑，各自的偏好保存在 desktop-preferences.json 的 automaticUpdates 布尔字段中。开关控制后台下载，关闭后仍可手动下载。开启后立即检查或下载当前可用版本。已忽略的版本不自动下载。安装和重启均需明确点击，普通退出不会安装。

匹配当前架构的新版本下载并校验成功后，登录后的主窗口在侧栏账号附近显示版本卡。展开时位于设置上方，折叠或窄窗口时仅在设置上方显示带小黄点的更新图标，点击进入更新页。下载期间隐藏侧栏提醒，进度仍在更新设置页显示。仅在 downloaded 状态提醒，下载失败在设置页显示错误并允许重试。在更新设置页只显示原有控制区。忽略写入本机 ignoredUpdate 版本号，重启后继续隐藏该版本，设置中仍可手动安装。下一版本可以再次提醒。

主窗口仅能传回忽略或重启操作和当前版本号。宿主拒绝旧版本、重复启动、错误来源与不可安装的候选。点击「重启更新」复用已下载的更新，申请重启并调用原生更新器，成功后自动打开新版。已有下载可直接复用，失败时显示信息。收到 Electron 的 before-quit-for-update 事件后允许窗口直接关闭，避免普通关闭确认或菜单栏偏好阻塞换包。仅支持手动安装时按钮改为「查看更新」，进入设置。应用菜单「检查更新…」也可主动打开设置。

macOS Developer ID 签名的安装版使用原生自动安装。当前 ad-hoc 安装版可下载并校验相同架构的 DMG，打开后由用户手动安装；不能显示“重启自动安装”。开发源码可手动检查，但不下载安装。没有适配安装包时保留 Release 链接并准确提示。

## 发布契约

正式版标签、package.json 与锁文件版本必须一致，标签不得有预发布后缀。测试版标签为 `v主.次.补丁-beta.N` 且 Release 标记为 prerelease（非 latest），版本一致性要求相同。Release 至少上传同次构建的 DMG、ZIP、`latest-mac.yml`、blockmap（如生成）和 `SHA256SUMS.txt`；测试版构建同样生成 `latest-mac.yml`，Beta 渠道据此使用相同的下载与校验流程。签名正式发布工作流使用 Developer ID、Apple 公证凭据，签名安装要求相同 Apple Team；私钥仅由 CI secrets 提供，不能进入应用、日志或仓库。

原生更新器使用选中 Release 的固定标签地址与 latest channel，allowDowngrade=false，allowPrerelease 仅在选中候选为测试版时开启；固定地址保证不会被其他 Release 抢占下载。更新元数据版本必须与选中 Release 相同。手动 DMG 下载仅接受本仓库该标签下的固定文件名，流式落入宿主私有更新缓存，按 GitHub asset SHA-256 digest 或同 Release 的校验清单验证大小与内容，成功后原子完成；失败不暴露半成品，不关闭 TLS、签名或 Gatekeeper 校验。

## 重启边界

非常驻服务重启前通过自有服务的私有 IPC 申请短期空闲锁。重启不检查任务运行状态，执行中的任务可能中断。服务仍检查沟通、Runtime 测试、插件更新及写操作。繁忙或无法确认时保留下载，用户可稍后重试。获准后暂时阻止新写入和调度，失败释放锁，超时自动释放。常驻模式下窗口重启，后台仍运行，取得同一重启锁后切换后台版本。不会替用户暂停、结束或验收任务。

本机签名构建使用 electron-builder 的 ZIP 目标，让打包器在签名前写入 Resources/app-update.yml。原生更新器即使使用固定版本地址，也要从该文件读取下载缓存目录。仅保留签名应用，丢弃中间 ZIP。

授权的 ad-hoc 正式发行在 Release 中标明签名状态。首次切换到 Developer ID 签名须手动安装。

参考：[electron-builder 更新](https://www.electron.build/v26/docs/features/auto-update/)、[Electron macOS 签名要求](https://www.electronjs.org/docs/latest/api/auto-updater)。

大文件网络恢复：`recover-release-upload.yml` 仅接收已有草稿 ID、原始完整源码 SHA 和本机分片清单 SHA-256。操作者将同次构建的 DMG/ZIP 按不超过8MiB拆分，上传 `upload-part-<原文件名>-<三位序号>` 与 `upload-parts.json`；清单包含每个原文件及有序分片的 name/size/sha256。Runner 校验清单、分片、还原文件与原 SHA256SUMS.txt，一致才上传缺失安装包，不重建、不覆盖已有附件、不发布草稿。两个原文件远端校验成功后仅删除这些临时分片及清单；失败保留以便续传。这是现有 GitHub Actions 的传输恢复入口，不引入服务或改变应用签名。

更新下载缓存位于私有配置目录的 `updates/`。更换工作目录时不允许并发下载；更新缓存不随业务目录搬运，打开安装包时解析当前配置缓存路径。
