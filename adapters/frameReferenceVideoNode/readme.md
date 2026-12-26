# 首尾帧＋参考图

通过 Toonflow 的插件开发工具构建此目录，安装 `frameReferenceVideoNode.umd.js`。在媒体模型中导入支持三口视频输入的供应商，例如 `h3Omni.ts`，再在画布上添加「首尾帧＋参考图」节点并选择视频模型。

1.8.0 搭配适配器 1.12.0 和 Bridge 0.31.0。时长与帧数留空默认 124 帧。可填大于 0 到 10 的秒数或 1–240 的整数帧数，二选一。按 24 fps 向上对齐到 5 + 17k 帧，不裁剪。10 秒交付 243 帧、10.125 秒。工具传 `duration` 或 `frames`，传 `duration: null` 恢复默认。节点用宿主的 `other.frames` 转交帧数。常用时长只作提示，按实际帧数校验资源。回执见 `preparation.requestedFrames`、`frames`、`duration`。

把素材节点的图片输出拖到「首帧」「尾帧」或「参考图」。H3 Omni 可只接参考图，三口至少连接一张图片。两个引导口各容纳一张，用来指定开头或结尾的画面。参考图可连接多张并拖动排序。提示词里输入 `@` 可以引用某张参考图，重排时引用仍指向同一张图。点击「生成视频」一次提交全部输入。

选择 H3 DWD · 两步时，连接首帧、尾帧或两帧。DWD 的「生成音轨」默认开启，关闭即可获得无音轨 MP4。已有独立参考图时，可切回 Omni 或移除参考图连线。DWD 自定义画幅和尺寸需要 Bridge 0.28.0。

H3 Omni 的三个图片口合计最多 11 张，参考图最多 9 张。切换到 H3 模型时，尺寸和画幅恢复为按素材试跑。尺寸留空时，启用实测资源档位的 Windows Bridge 按所选画幅或素材画幅生成约 480p 样片。Omni 与 DWD 都可以选预设、传画幅或填自定义宽×高，例如 576×1024 或 700×700，由 Bridge 按所选模型的实测资源校验。

Bridge 接收原素材并在任务副本中等比缩放，以渲染像素、帧数和素材像素校验资源。合规的偶数输出尺寸原样交付，奇数宽高自动对齐到最近偶数。节点显示成片尺寸、调整原因和慢速状态。请求超限时显示 Bridge 给出的触发项与可用尺寸建议。

Windows Bridge 的 H3 Omni 和默认有声的 DWD 默认交付 124 帧、24 fps 的有声 MP4，音轨由 H3 生成，规格为 32 kHz 立体声。超过 180 秒标为慢速，600 秒是实测档位的准入估算上限。

## Agent 与 MCP

从 1.2.0 起，内置 Agent 和外部 MCP 客户端共享以下节点操作。先用 `getNodeTools` 查询当前节点，再经 `nodeTools` 调用。

| 节点函数 | 参数与结果 |
| --- | --- |
| `node:getConfig` | 无参数。返回当前配置、预设、提示词、三个输入口的就绪状态，以及最近任务的 `preparation`（实际尺寸、内部渲染尺寸、调整原因和告警）。 |
| `node:setConfig` | 可同时指定 `providerId` 与 `modelId`，也可只改 `duration` 或 `frames`、`resolution` 或模型支持的 `ratio`。DWD 可设置 `generateAudio`，默认 `true`，需要静音时设为 `false`。H3 的显式 `resolution` 决定画幅。复用节点试跑时，显式传 `{"resolution":"","ratio":""}` 恢复约 480p 并按素材推断画幅，也可用 `ratio` 指定画幅。 |
| `node:setReferenceOrder` | `order` 是已连接参考图的完整列表，每项传 `source` 和 `sourceHandle`。 |
| `node:setPrompt` | 传 `prompt`。用 `{{ref 1}}` 按参考图当前顺序编号，支持换行。 |
| `node:generateVideo` | 无参数。启动或续查后返回 `running`。 |
| `node:getGenerationStatus`、`node:cancelGeneration` | 查询任务、输出和错误，或请求停止。生成成功后取 `outputs.video.value.url`。 |

连接设置、完整调用示例和可安装的技能见 [H3 Omni 接入说明](../readme.md)。
