# 数字员工长期记忆

Baton 使用随 Electron 分发的 Node 运行独立 stdio MCP worker。宿主绑定员工、任务或沟通、来源和库路径。四个工具为 remember、recall、correct、forget。员工通用记忆可跨任务使用，context 范围跟随任务或沟通。调用前召回最多三项，源自当前员工库，检索失败时普通工作继续。

## 存储与推理

数据库位于 records/memory/<员工 ID>/memory.db。旧 employee-memory 中的单员工目录在首次绑定时整体改名，保留 SQLite 文件、日志、内容哈希、向量以及修订关系。写操作使用 SQLite 即时事务。同一任务不能检索其他任务的限定记忆。过期、已更正和已忘记的记录在检索时排除。

worker.mjs 使用现有 MCP 协议，store.mjs 持有数据库操作。embedding.mjs 用本地 Hugging Face tokenizer 和 ONNX Runtime 对多语言 MiniLM 输出做平均池化和归一化。SQLite-vec 计算余弦相似度，全文索引和字面匹配参与混合排序。模型来自固定版本的 Xenova/paraphrase-multilingual-MiniLM-L12-v2，权重和分词文件在打包时核验 SHA-256，员工调用时全程离线。

开发和真实模型测试可将 BATON_MEMORY_MODEL_HOME 设为直接包含 model.onnx、tokenizer.json、config.json 的目录。源码默认从仓库的 .data/memory-model 读取，安装包固定读取 Contents/Resources/memory。设计沿用 mcp-memory-service 13.3.0 的员工库格式；Node worker 负责当前工具行为。

## 目录管理

`binding.mjs` 根据已校验的员工 ID 为目录请求启动 `management.mjs`。该进程只通过宿主 IPC 接收单次请求，不注册模型工具。列表与删除无需加载向量模型，更正复用正文检查和向量计算。写入事务内再次确认版本仍有效，避免旧页面覆盖新记录。修订产生内容哈希冲突时，结合父版本区分 ID，保留 contentKey 用于重复内容检查。目录不会向客户端返回向量、数据库路径和原始来源元数据。
