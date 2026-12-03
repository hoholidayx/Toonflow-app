# 首尾帧＋参考图

通过 Toonflow 的插件开发工具构建此目录，安装 `frameReferenceVideoNode.umd.js`。在媒体模型中导入支持三口视频输入的供应商，例如 `h3Omni.ts`，再在画布上添加「首尾帧＋参考图」节点并选择视频模型。

把素材节点的图片输出拖到「首帧」「尾帧」或「参考图」。H3 Omni 可只接参考图，三口至少连接一张图片。两个引导口各容纳一张，用来指定开头或结尾的画面。参考图可连接多张并拖动排序。提示词里输入 `@` 可以引用某张参考图，重排时引用仍指向同一张图。点击「生成视频」一次提交全部输入。

H3 Omni 的三个图片口合计最多 11 张，参考图最多 9 张。可选择横屏 768×448、1280×720，竖屏 448×768、720×1280，或方形 576×576、768×768。可自定义宽×高，留空使用 768×448。Bridge 等比缩小超限的任务图片，最长边为 2048 px。成片最长边为 1280 px，并受目标机已验收档位约束。接单后节点显示实际尺寸和缩放告警，工作区原素材仍按原格式保存。

在 Bridge 配置的同画幅宽高和图片数范围内，自定义偶数尺寸原样出片，例如 576×1024。超限按比例缩小，奇数边向下对齐为偶数，最短边为 32 px。

## Agent 与 MCP

从 1.2.0 起，内置 Agent 和外部 MCP 客户端共享以下节点操作。先用 `getNodeTools` 查询当前节点，再经 `nodeTools` 调用。

| 节点函数 | 参数与结果 |
| --- | --- |
| `node:getConfig` | 无参数。返回当前配置、预设、提示词、三个输入口的就绪状态，以及最近任务的 `preparation`（实际尺寸和告警）。 |
| `node:setConfig` | 可同时指定 `providerId` 与 `modelId`，也可只改 `duration`、`resolution` 或模型支持的 `ratio`。自由尺寸模型通过 `resolution` 设定画幅，省略 `ratio`。传 `{"resolution":""}` 可恢复 H3 默认尺寸。 |
| `node:setReferenceOrder` | `order` 是已连接参考图的完整列表，每项传 `source` 和 `sourceHandle`。 |
| `node:setPrompt` | 传 `prompt`。用 `{{ref 1}}` 按参考图当前顺序编号，支持换行。 |
| `node:generateVideo` | 无参数。启动或续查后返回 `running`。 |
| `node:getGenerationStatus`、`node:cancelGeneration` | 查询任务、输出和错误，或请求停止。生成成功后取 `outputs.video.value.url`。 |

连接设置、完整调用示例和可安装的技能见 [H3 Omni 接入说明](../readme.md)。
