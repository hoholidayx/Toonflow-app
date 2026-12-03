# 首尾帧＋参考图

通过 Toonflow 的插件开发工具构建此目录，安装 `frameReferenceVideoNode.umd.js`。在媒体模型中导入支持三口视频输入的供应商，例如 `h3Omni.ts`，再在画布上添加「首尾帧＋参考图」节点并选择视频模型。

把素材节点的图片输出分别拖到「首帧」「尾帧」或「参考图」。首尾帧各接一张图，参考图可连接多张并拖动排序。提示词里输入 `@` 可以引用某张参考图，重排时引用仍指向同一张图。点击「生成视频」一次提交全部输入。

节点通过供应商模型的 `frameImageInputs` 声明识别自由尺寸或固定档位。H3 Omni 的首帧、尾帧和参考图合计最多 11 张。在分辨率框输入宽×高，留空使用 768×448。适配器保留图片字节、引用顺序和尺寸输入。Bridge 校验尺寸及素材，节点显示返回的错误。

## Agent 与 MCP

从 1.2.0 起，内置 Agent 和外部 MCP 客户端共享以下节点操作。先用 `getNodeTools` 查询当前节点，再经 `nodeTools` 调用。

| 节点函数 | 参数与结果 |
| --- | --- |
| `node:getConfig` | 无参数。返回当前配置、兼容模型与能力表、提示词，以及三个端口的上游节点、端口和就绪状态。 |
| `node:setConfig` | 可同时指定 `providerId` 与 `modelId`，也可只改 `duration`、`resolution` 或模型支持的 `ratio`。沿用原来的单字段调用 `{"resolution":""}` 可恢复 H3 默认尺寸。 |
| `node:setReferenceOrder` | `order` 是已连接参考图的完整列表，每项传 `source` 和 `sourceHandle`。 |
| `node:setPrompt` | 传 `prompt`。用 `{{ref 1}}` 按参考图当前顺序编号，支持换行。 |
| `node:generateVideo` | 无参数。启动或续查后返回 `running`。 |
| `node:getGenerationStatus`、`node:cancelGeneration` | 查询任务、输出和错误，或请求停止。生成成功后取 `outputs.video.value.url`。 |

连接设置、完整调用示例和可安装的技能见 [H3 Omni 接入说明](../readme.md)。
