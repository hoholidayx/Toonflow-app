---
name: toonflow-h3-video
description: 在 Toonflow 画布用 H3 Omni 从纯参考图、单首帧、单尾帧或组合素材生成视频，选择横屏、竖屏或方形，也可从已有视频选取 4–15 秒进行本地复刻、动作迁移、选声和回贴。适用于 Toonflow 内置 Agent 和通过 Toonflow MCP 操作画布的外部 Agent。
metadata:
  displayName: H3 Omni 视频与本地片段重拍
---

# H3 Omni 画布操作

用户提供图片并想生成新镜头时，选「首尾帧＋参考图」。用户提供原片并指定时间段、希望复刻镜头或迁移动作时，选「本地片段重拍」。设置节点、提交生成、另存成片是独立操作，按用户要求的阶段执行。

## 定位画布与素材

1. 从受信任的 HTTPS 入口打开局域网实例的目标画布，保持页面连接。外部客户端使用设置中的 MCP 配置，调用 `getAppState({})`，从该页面取 `connectionId`（连接项的 `id`）、`directory`、`canvasId`。切换入口或刷新后重新获取三项。内置 Agent 使用会话绑定的画布工具。
2. 用 `findCanvasNodes` 找现有节点。需要新增时，调用 `getCanvas({"include":["nodeTypes"]})`，将 `availableNodeTypes[].type` 的完整值和 `position` 传给 `addNode`。例如列表返回 `remote-imageNode` 时须保留 `remote-`。列表有 `nextCursor` 时保持原查询参数续页。从 `getCanvasNodes` 的 `fields: ["ports","outputs"]` 查上游素材的真实输出端口。
3. 用 `connectNodes` 提交 `connections`，每项含 `source`、`sourceHandle`、`target`、`targetHandle`。用 `getNodeTools` 传 `nodeIds: [节点ID]`，按返回的 schema 调用 `nodeTools`。缺少 `node:generateVideo` 时核对节点版本、启用状态和页面顶部的 Agent 视频生成权限。

五个画布读取工具同时报 `reading 'digest'` 时，核对被控浏览器的地址和证书信任。保存当前操作后从 HTTPS 重开画布，重新绑定连接。若 `addCanvas`、`renameCanvas` 或 `switchCanvas` 在返回概览时报错，先用 `getAppState` 和 `getCanvas({"include":["canvases"]})` 核实实际画布，再决定是否重试。

以下是外部 MCP 的 `tools/call` 参数示例。用实际连接、工作区、画布和节点 ID 替换示例值。内置 Agent 调用同名 `nodeTools`，传入 `arguments.args` 这一层即可。

```json
{
  "name": "nodeTools",
  "arguments": {
    "target": { "connectionId": "<连接 ID>", "directory": "<工作区绝对路径>", "canvasId": "<画布文件>.json" },
    "args": { "nodeId": "<重拍节点 ID>", "name": "node:setConfig", "args": { "mode": "recreate", "start": 2, "end": 7 } }
  }
}
```

## 首尾帧＋参考图

- 先调 `node:getConfig({})` 确认实例提供的规格。模型的 `frameImageInputs.allowReferenceOnly` 为 `true` 时，可只接 `referenceImages`。这项能力随节点 1.4.0、适配器 1.7.0 和启用混合参考的新版 Bridge 发布。
- 按用途把图片接到 `firstFrame`、`lastFrame` 或 `referenceImages`，三口至少连接一张。需要指定开头或结尾画面时，再接对应的引导口。首尾帧各容纳一张，独立参考图最多 9 张，合计最多 11 张。传原图及原顺序，Bridge 会将任务工作图最长边缩到 2048 px 以内并保留宽高比。
- 调 `node:getConfig({})` 读取 `models`、`resolutions` 和按实际顺序列出的 `inputs`。选 H3 时，将 `providerId`、`modelId` 一起传入 `node:setConfig`。横屏有 768×448、1280×720，竖屏有 448×768、720×1280，方形有 576×576、768×768。也可传自定义宽高，例如 `{"resolution":"1280x720"}`，或用 `{"resolution":""}` 恢复默认 768×448。Bridge 将成片限制在 1280 px 长边以内，按同画幅和本机已验收的资源档位选取实际尺寸。
- H3 Omni 的画幅由 `resolution` 的宽高决定，调用 `node:setConfig` 时省略 `ratio`。例如自定义 9:16 竖屏可传 `{"providerId":"h3Omni","modelId":"h3-omni","resolution":"576x1024"}`。新版 Bridge 在同画幅的宽高与图片数范围内保留自定义偶数尺寸，超限等比缩小并返回实际尺寸。节点 1.3.1 在提供宽高时接受旧调用附带的 `ratio`，只有比例时会提示填写宽高。
- 参考图从 1 编号，首尾帧不占编号。需调整次序时，将 `inputs.referenceImages` 中每项的 `source`、`sourceHandle` 按目标顺序组成完整 `order`，调用 `node:setReferenceOrder`。先排图，再调 `node:setPrompt`，例如 `{"prompt":"让 {{ref 1}} 中的人物沿 {{ref 2}} 中的小路前行"}`。H3 适配器按该顺序传为 `<Picture 1>`、`<Picture 2>`。
- 需要出片时调一次 `node:generateVideo({})`，随后间隔查询 `node:getGenerationStatus({})`，记录 `task.taskId`。`status: "running"` 表示页面正在生成或恢复。原任务的 `task.state` 为 `succeeded` 且已有 `outputs.video.value.url` 时，读取成片，再用 `node:getConfig({})` 的 `preparation.actualResolution` 和 `preparation.warnings` 核对尺寸与缩放。重开画布后页面状态可能是 `idle`，继续用原 `task.taskId`、`task.state` 和输出核对结果。失败时读取 `error`，已有输出可能来自上一版。接单结果未知时先复查原任务，用户要求停止时才调用 `node:cancelGeneration`。

## 本地片段重拍

1. 将原视频接 `source`。可选参考口为主体 `subject`、首帧 `first`、尾帧 `last`、声音 `audio`，每口一个素材。通过 `node:getConfig` 核对已接素材及两个模式各自的提示词。
2. `node:setConfig` 的 `start`、`end` 是原片时间轴上的秒数，选区连续且长 4–15 秒。原片复刻用 `recreate`，默认从选区提取首、中、尾帧。动作迁移用 `transfer` 并连接目标主体图。该节点固定使用 `h3Omni / h3-omni-retake`，尺寸及帧数由选区生成，Bridge 需已启用相应档位。
3. `node:setPrompt` 传 `prompt`，可附 `mode` 只改该模式的提示词。`<Video 1>` 指整段动作，`<Picture 1>` 指主体图，存在参考声音时可写 `<Audio 1>`。
4. 调一次 `node:generateVideo({})` 后查 `node:getGenerationStatus({})`。截取素材时可能尚无 `taskId`。有未决任务时，在原工作区原画布续查同一 ID；`running` 时继续查询。遇到 `failed` 读取 `error`，并核对 `resumable`。已经成功后再调生成会创建新版本，仅在用户要另一版时执行。
5. 从 `versions[].id` 选版本，传给 `node:selectVersion` 的 `versionId`。`node:setSound` 的 `sound` 可选 `generated`（生成声）、`original`（选区原声）或 `silent`（静音）。选声后保持画布打开，通过 `node:getGenerationStatus` 查 `postprocess`，核对回执中的 `name`、`versionId`、`sound`。等 `postprocess.status` 为 `succeeded` 后，从 `postprocess.path` 或 `outputs.video.value.url` 取片段；失败原因在 `postprocess.error`。
6. 用户需要整片时再调 `node:joinVideo({})`，按同样方式等回贴完成，取 `outputs.fullVideo.value.url`。回贴按当前版本和声音另存完整视频，后续画布节点可直接连接对应输出口。
