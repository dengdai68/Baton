# 协作时序图的草图渲染

设计稿通过本地脚本使用 draw.io 的草图笔触。这个目录归属于离线 HTML 原型。Baton 的任务事件、泳道布局、文字、点击区域和动画仍由原型页面管理。桌面产品和服务的构建均无需加载此依赖。

## 上游版本

draw.io 固定为 `v32.7.10`，提交为 `7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38`。该版本的 README 标明其草图库为 Rough.js 4.6.6。[上游版本](https://github.com/jgraph/drawio/releases/tag/v32.7.10) · [Rough.js 版本说明](https://github.com/jgraph/drawio/blob/7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38/src/main/webapp/js/rough/README.md)

| 文件 | 取自 | SHA-256 |
| --- | --- | --- |
| `rough.min.js` | [draw.io 随附的浏览器构建](https://github.com/jgraph/drawio/blob/7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38/src/main/webapp/js/rough/rough.min.js)，逐字节保留 | `2ea1ec2378ed9a64a0cd053edef6d9f3d1545b6e568938bc1bde2f990608310a` |
| 上游 `diagramly/Editor.js` | [版本对应的完整源码](https://github.com/jgraph/drawio/blob/7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38/src/main/webapp/js/diagramly/Editor.js)，用于核对摘录 | `880efaf0892f50eb7e55ef18ae78a39d2b7d2edf47fb215406a8b52e09974998` |
| `drawio-rough.js` | 下述三个函数及原型适配 | `9af311ab00ff4a1f5d18c8813e2d2ab1d231d155019ac060de4830f1a0ce1097` |

`drawio-rough.js` 直接摘录 `Editor.createRoughCanvas`、`RoughCanvas.prototype.getStyle`、`RoughCanvas.prototype.limitFill` 及填充限制常量。上游函数仅清理了空行尾部的空白和一处混合缩进。draw.io 的画布适配将 Rough.js 的输出交给页面的 SVG 路径接收器。样式函数依据图元 ID 产生随机种子，保留顶点，并限制大面积排线的数量。[绘制适配](https://github.com/jgraph/drawio/blob/7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38/src/main/webapp/js/diagramly/Editor.js#L3136-L3248) · [样式与排线边界](https://github.com/jgraph/drawio/blob/7afea0175e310a1d0ac2dad8ccc3b4ada0b01b38/src/main/webapp/js/diagramly/Editor.js#L3320-L3526)

## 使用接口

依次载入 `rough.min.js` 和 `drawio-rough.js`。本地包装提供 `window.drawioRoughRenderer`，填充样式支持 `solid` 和 `hachure`，默认 `solid`。页面负责主题颜色。包装提供 draw.io 读取样式需要的 `mxUtils.getValue` 空值回退、`mxConstants.NONE`、单元 ID、尺寸和 1 倍比例。浏览器构建已包含其运行依赖，可直接从磁盘载入。

- `styleFor(id, style, colors, bounds)` 返回 draw.io 绘制选项。使用稳定的字符串 ID。传入 `{stroke, fill, strokeWidth}` 和 `{width, height}`，颜色为空或 `none` 表示省略相应绘制。可设置 draw.io 的 `jiggle`、`bowing`、`hachureGap` 等选项。
- `createCanvas(sink)` 调用上游 `Editor.createRoughCanvas`，返回已覆盖绘制方法的 Rough.js 画布。调用 `canvas.path(pathData, options)` 或 `canvas.rectangle(x, y, width, height, options)` 时，接收器提供 `begin`、`moveTo`、`curveTo`、`lineTo`、`end`、`stroke`、`fill`。排线使用接收器的 `state`、`setStrokeAlpha`、`setStrokeColor`、`setStrokeWidth`、`setDashed` 并在绘制后恢复笔触。提供 SVG 容器 `root` 时，draw.io 会为生成的排线标记 `data-rough-fill`。

draw.io 摘录的版权归 JGraph Holdings Ltd 和 draw.io AG，遵循 [Apache License 2.0](LICENSE-Drawio.txt)。Rough.js 和其中打包的依赖使用 [MIT 许可](LICENSE-RoughJS.txt)。
