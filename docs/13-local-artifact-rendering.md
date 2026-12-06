# 工作目录与 CHANGE

文件和媒体预览的查询字段错误统一返回 HTTP 400 和 `{error, field}`。差异接口使用含仓库前缀的工作区相对路径；HEAD 沿用 HTTP 语义仅返回状态及响应头。

历史快照预览按 Run 与 Artifact ID 读取。两个连续版本均为可校验的 UTF-8 文本、在预览大小范围内时，使用 Git 比较不可变快照并给出增删行数。缺少基线、快照标为删除或文件为二进制时，差异数为空。

产物快照和 `workspace-baseline.json` 遵循工作目录各级 `.gitignore`。子目录规则只匹配该目录内的路径，支持目录规则和 `!` 例外。目录一旦被忽略，采集就跳过整棵子树。嵌套仓库使用自己的规则。即使文件已被 Git 跟踪，命中忽略规则也会跳过。

捕获和文件浏览按任意层级的完整目录名排除工具缓存。`TOOL_CACHE_DIRECTORIES` 包含以下目录名。

`.pip-cache`、`.npm`、`.pnpm-store`、`.uv-cache`、`.mypy_cache`、`.pytest_cache`、`.ruff_cache`、`.tox`、`.nox`、`.gradle`、`.parcel-cache`、`.turbo`。
文件树和变更列表另有点路径、构建产物及临时文件的展示过滤，默认隐藏 `build/`、`dist/`、`tmp/` 等生成目录；`out/` 常存放渲染成品，保持可见。可交付的 `build/`、`dist/`、`tmp/`、`out/` 按普通文件捕获，除非项目显式忽略。

恢复 Run 时按当前规则过滤旧基线中的条目，保留基线原件。历史产物通过 SQLite 视图隐藏缓存目录，原记录和文件保留；历史 `.gitignore` 无法重算，不追溯过滤。

沟通附件不是 Task Artifact：原文件保存在 `communications/<会话ID>/attachments/<附件ID>/<原文件名>`，单文件最多 20 MiB，同名文件不覆盖。Store 登记元数据并冻结到消息；下载检查本会话引用、路径、链接及 SHA-256/字节，以 attachment/octet-stream 返回原字节。损坏/缺失明确报错，不回退任意本机文件；员工得到可见消息中的实际位置后自行读取，不自动注入文件正文。

## 文件视图

任务空间的「文件」默认打开当前文件，可切换到变更。文件角标按已记录产物的相对路径去重。泳道按快照 ID 打开历史版本。当前文件树展示工作目录此刻的可浏览文件。 Python 虚拟环境按 venv、.venv 目录名或 pyvenv.cfg 标记识别，采集、产物展示和 `repos/` 代码仓库树均排除这些目录，venv2 等任意命名的环境不计入文件。

工作目录中的根文件、工作流自定义目录、媒体和绑定的 `repos/` 均按上述规则列入文件树。浏览与 CHANGE 查询以只读方式使用 Git。

内部 `.git`、`.baton`、已废弃的展示清单和已知凭据文件不公开，符号链接不跟随。目录按需展开，每页200项，可继续加载，不再递归截断1000项。

文件内容按选择读取：Markdown 使用本地 marked + DOMPurify；代码按语言高亮；PNG/JPEG/GIF/WebP 通过受限 raw 接口展示，SVG 作为源码。大文件/二进制仍列出并可完整流式下载，不强行生成文本预览。

当前文件与 CHANGE 的根目录使用同一紧凑样式，不为折叠根保留分组空白。当前文件工具栏在刷新旁提供下载：未选择文件时禁用；下载选中文件的完整当前字节，不下载预览转换文本或历史快照。`GET /api/runs/:runId/working-directory/content?download=1&path=...` 走同一认证与工作根/敏感文件/符号链接检查，以 attachment 和 octet-stream 流式返回；不受预览截断上限影响。客户端保存前检查响应错误，失败保留当前任务页面并提示，不声称保存成功。文件仍可被外部进程修改，不提供冻结快照保证。

## 工作区协议

不再生成或读取 `.baton-workspace.json` 作为展示白名单；已有文件不修改、不迁移。目录位置由工作流的 `artifactPaths` / 交付要求约定，可用任意规范的工作目录相对路径，未指定时不自动填充 docs。`repos/` 保留研发员工绑定仓库的检出和初始提交关联，不限制其他业务目录。任务详情展示相对工作路径，复制得到绝对路径。

`GET .../working-directory?path=<目录相对路径>&offset=N` 返回该层 `entries`、`path` 与 `nextOffset`（末页为null），根path缺省为空，offset为非负整数。当前文件和CHANGE使用同一真实路径层级，不依赖此目录分页才能显示已删除文件。刷新重新读取已展开目录，读取失败允许重试，分页和目录选择不串入其他Run。

新工作根初始化 Git，`repos/` 下克隆仓库注册为 gitlink，不暂存员工文件或改变子仓库索引。初始化失败只写诊断。

## 差异

CHANGE 目录树仅展示变更文件与目录，不显示额外说明或空态文案；实际读取错误放在树外，比较基准在右侧文件预览头部展示。

子仓库使用根仓库首次提交中保存的 gitlink 作为任务初始版本，对比当前文件，覆盖已提交与未提交改动。没有初始记录时明确标注 HEAD 回退；缺失对象报读取错误。由平台初始化的工作根使用自己的初始化提交作为任务初始版本，覆盖本任务已提交、未提交与未跟踪文件；已有外部根仓库没有此初始化记录时回退HEAD，不能把外部项目全部历史当作任务更改。不因为文件在docs外或体积大而隐藏。冻结交付快照继续受单文件20MiB和文件数上限约束，不把当前可下载文件冒充不可变快照；执行文件记录覆盖所有业务路径，失败如实写诊断。

CHANGE 与当前文件使用同一树渲染器，按真实相对路径层级展示，不额外套「工作目录/仓库」标题；排序、图标、层级与折叠操作一致，CHANGE 另有新增/修改/删除标记。两种视图各自保留选择、折叠与滚动状态。仓库比较基线显示在选中文件的预览头部，不作为额外目录分组。支持行内/左右、仅差异/完整文件，完整上下文通过 `full=1` 按需读取，仍有大文件和二进制提示。

## 读取边界

Artifact 内容使用冻结 SHA-256 与字节信息验证；错误不冒充为空文件。路径与符号链接读取限制保护预览和快照，不构成员工文件操作沙箱，也不参与业务结果验收。文件内容不进入历史全文索引。

## 执行中新克隆仓库

任务调用自动注入同步 PostToolUse Hook，私有调用级 socket 只触发 Run Files 发现仓库，不接受任务身份或任意路径，不产生协作消息。工作目录下普通 `.git` 目录仓库按路径登记；跳过链接、内部目录及依赖/构建目录。基准取 Git HEAD reflog 中明确的原始 `clone: from` commit，因此同一工具调用中的后续提交也不会覆盖克隆起点；没有可信克隆记录的仓库明确显示缺少基准，只提供 HEAD 未提交差异。不猜测远程 main，不将首次观察的最新 HEAD 冒充克隆起点。

基准存于 Run Files 私有元数据，同一路径首次登记后不变；提交、push、重试和重启不更新。CHANGE 和逐文件 diff 使用同一仓库发现与固定基准，按最深仓库归属读取，不重复展示外层仓库引用。无需改造 submodule，不修改员工 index/HEAD/Hook。读取 CHANGE 与调用结束时补查，Hook 失败记诊断但不改变任务业务结果。已有冻结子模块基准仍保留。独立 clone 后再修改是推荐执行方式；本地 git init/worktree 的基准不自动推断。

当前文件与 CHANGE 左侧目录树仅展示文件/目录及必要操作，移除空目录、展开后读取、无更改、仓库基准等提示段落及 CHANGE 解释副标题；实际读取错误移至树外，比较基准保留在右侧预览头部。仅展示变更，无 CLI/API 协议变化。

任务协作附件保存于 runs/<runId>/attachments/<attachmentId>/<原文件名>，与交付快照分开。POST /api/runs/:id/attachments?name=... 接收 application/octet-stream，最多20 MiB；GET /api/runs/:id/attachments/:attachmentId 下载，?preview=1 仅允许按实际文件签名识别的位图。写入逐层拒绝符号链接与非法文件名，读取检查归属/大小/sha256，登记失败清理本次文件。任务删除复用 Run Files 暂存删除流程。

## 文件查询预算

摘要复用以设备/inode/大小/mode/mtimeNs/ctimeNs 为失效依据；读取前后校验，变化内容以 4 路流式哈希。Git 仓库发现缓存目录指纹和稳定比较基线，工具 Hook 合并并保留重扫；普通目录分页复用最多 1 秒的排序结果，目录变化即失效。新文件、删除、克隆登记和提交后差异仍检查实际工作树。

任务/沟通附件上传下载使用有界流；原件下载经匿名临时快照完整验证后发送。图片列表使用 144 px 缩略图，点击全屏才读取原件；私有 ETag 必须通过归属和完整性校验。缩略图是可丢弃派生数据，不进入 SQLite/Artifact。像素/队列/缓存限制见 [docs/28](28-performance-architecture.md)。


经理工作流上下文作为内部输入文件：每次Trace的workflow.md由Task冻结定义确定性生成（0600、wx排他创建、最多1MiB，返回绝对路径/bytes/SHA256），与prompt-snapshot.json一起保留在Run Files私有Trace目录；它不是员工交付Artifact，不复制进业务工作目录。既有文件或符号链接拒绝覆盖，生成失败不启动该次Provider。

## 当前文件与历史快照的音视频预览

工作文件的 `content` 和快照的 `content` 返回 `audio: true` 或 `video: true`、`binary: true`、MIME、字节数及空正文。快照按 Run 和 Artifact ID 读取。工作文件用 `content?media=1&path=…` 播放，快照用 `artifacts/:id/raw` 播放。两者接受认证 GET、HEAD 和单段字节 Range（闭区间、开放结尾、后缀），完整响应 200、部分 206、无效区间 416。

| 格式 | MIME | 文件头 |
| --- | --- | --- |
| MP3 | audio/mpeg | ID3 或 MPEG 帧同步（0xFFE0 掩码） |
| WAV | audio/wav | RIFF 且偏移 8 为 WAVE |
| M4A | audio/mp4 | 偏移 4 为 ftyp |
| AAC | audio/aac | ADTS 同步（0xFFF0 掩码） |
| OGG、OGA、Opus | audio/ogg | OggS |
| FLAC | audio/flac | fLaC |
| MP4、M4V、MOV | video/mp4、video/quicktime | ftyp；MOV 也接受 moov、mdat、wide |
| WebM、OGV | video/webm、video/ogg | EBML 标记、OggS |

Run Files 检查路径、敏感文件、符号链接及常规文件，在 no-follow 描述符上校验文件头。快照每次读取都核验冻结字节数和完整 SHA-256，再按请求区间传输。文件头只标识容器，解码由客户端完成。Mac 原生控件支持暂停、定位与视频全屏，解码失败时可下载。手机先经直连或 Relay 下载到应用缓存，超过 500 MiB 的媒体须手动分享。手机在工作文件的媒体请求中附带 `maxBytes=524288000`；若文件在查询元数据后变大，服务端会在发送媒体字节前返回 413。

Run Files 的物理根为 `<工作目录>/records`，集中保存任务与沟通的 Trace、快照、提示词和正文。任务 cwd 为 tasks/TaskID/RunID，沟通 cwd 为 communications/会话ID，沟通附件直接保存在该 cwd 的 attachments 子目录。内容逻辑引用与实际物理目录由 Run Files 解析，工作树不混入平台执行记录。现有业务路径不搬动，存储根搬运保留相对引用与内容摘要，见 docs/30。

员工启动目录：新普通任务与自动化采用 `<工作目录>/tasks/<TaskID>/<RunID>`；沟通采用 Store 首次分配并持久保存的 `<工作目录>/communications/<会话ID>`，群聊成员共享文件目录但原生会话独立。既有任务路径不重写，已分配的沟通目录不随工作根切换；目录变更重建模型上下文并保留聊天历史。内部附件、提示词和执行内容仍由 Run Files 管理，详见 docs/30-storage-layout.md 与 docs/17-communication.md。

## 提示词输入精简

提示词资料文件不是业务 Artifact：长目标/职责/消息原文存 records/runs/<RunID>/input-materials 或 records/communications/<会话ID>/input-materials，按 SHA256 寻址，0700目录/0600文件、排他创建，重用前核对原文且拒绝链接。workflow/<SHA256>/workflow.md 为冻结工作流稳定入口，每个 Trace 的 workflow.md 证据仍保留。资料物化失败停止调用，消息/历史接口仍返回原文，不将这些私有文件公开为额外交付。

显式存储清理可回收 visible_artifacts 排除的快照字节。Run Files 在读取或校验带 contentPurgedAt 的版本时返回「内容已在存储清理中移除」，产物 ID、原始字节数、摘要及 Trace 关联继续保留。
