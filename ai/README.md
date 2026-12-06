# 模块注册表

[代码地图](../docs/00-ai-map.md)列出常用入口。[注册表](module-registry.json)为每个模块保存唯一 ID、源码文件或目录、局部 README、负责文档和测试入口。
文件路径精确匹配，目录以 `/` 结尾，最具体的条目优先。新增源码根的一级子目录须显式登记。路径和测试引用使用仓库内实际名称。

模块的 `whenChanged.mustUpdate` 列出负责文档与局部 README。两者是同一个文件时只列一次。全表共用 `userVisibleUpdate` 指定的变更记录。
何时同步、如何验证暂存区或提交范围见[文档维护](../CONTRIBUTING.md#文档维护)。
