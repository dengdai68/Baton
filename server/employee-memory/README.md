# 员工长期记忆服务

宿主从任务或沟通绑定工作空间和稳定员工 ID。每位员工使用 records/employee-memory 下独立目录和 SQLite 数据库。worker.py 在进程内调用 mcp-memory-service 13.3.0，使用上游存储、检索、版本更正和软删除。baton_memory 是保留名称，工具参数没有可选择的员工或数据库地址。跨调用访问同一库时使用员工目录的文件锁。

remember 保存已确认事实，可选当前任务或沟通范围及 ISO 截止时间；recall 检索员工通用及当前范围，以当前时刻过滤失效记录；correct 修订；forget 软删除。自动召回从当前任务或消息获取检索词，已有库且匹配时才加入本轮参考资料。普通执行在召回失败时继续。任务文件、聊天全文和历史工具的原始输出不做批量采集。

macOS arm64 构建需要 uv 和 Python 独立发行版，构建阶段下载并校验模型，签名前一起装入应用。模型和运行时资源位于 ASAR 外，员工数据不写入应用。开发环境使用 BATON_MEMORY_PYTHON 指向安装了 requirements-macos.txt 中依赖的独立 Python，可用 BATON_MEMORY_MODEL_HOME 指定离线权重根目录。热路径禁用模型下载。测试用哈希向量只验证持久化与变更语义。

依赖来源为 [mcp-memory-service](https://github.com/doobidoo/mcp-memory-service/tree/4e48c94ac2beebfb21c1bd2c6d97000676f7e846)、[多语言 MiniLM 模型](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2) 和 [固定的 ONNX 转换版本](https://huggingface.co/Xenova/paraphrase-multilingual-MiniLM-L12-v2/tree/2c4055b12046f11709e9df2c122e59ffbdc2f900)。维护策略和当前验收范围见[生命周期报告](../../docs/development/employee-memory-lifecycle.md)。
