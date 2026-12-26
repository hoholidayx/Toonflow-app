---
name: toonflow-h3-video
description: 在 Toonflow 画布用 H3 Omni 或两步 H3 DWD 生成视频，可用首尾帧、Omni 独立参考图和 DWD 音轨开关，选择横屏、竖屏或方形，按秒或帧数指定长度。适用于 Toonflow 内置 Agent 和通过 Toonflow MCP 操作画布的外部 Agent。
metadata:
  displayName: H3 视频生成
  version: "1.8.0"
---

# H3 视频画布操作

用户提供图片并想生成新镜头时，选「首尾帧＋参考图」。局部重拍已停用。设置节点、提交生成、另存成片是独立操作，按用户要求的阶段执行。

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
    "args": { "nodeId": "<首尾帧＋参考图节点 ID>", "name": "node:setConfig", "args": { "duration": 10 } }
  }
}
```

## 首尾帧＋参考图

- 时长和帧数二选一。用 `node:setConfig` 传 `{"duration":8.5}`（秒，大于 0 且最多 10）或 `{"frames":48}`（1–240 整数）。换单位会清除另一项。新节点默认 124 帧，复用节点时传 `{"duration":null}` 恢复默认。
- 24 fps，Bridge 按 5 + 17k 帧向上对齐并原长交付。5 秒成片 124 帧，10 秒成片 243 帧（10.125 秒）。`durations` 仅列常用秒数。按 `node:getConfig` 的 `preparation.frames` 和 `preparation.duration` 汇报。超预算先说明原因和同画幅尺寸建议，不自行缩短或丢图。

- 调 `node:getConfig({})` 读取当前模型、尺寸预设和已连接的 `inputs`。模型支持纯参考图时，可只接 `referenceImages`。需要指定开头或结尾时才接 `firstFrame` 或 `lastFrame`。三口至少接一张图片，首尾帧各一张，独立参考图最多 9 张，合计最多 11 张。
- 用户指定两步 DWD 时，在 `node:setConfig` 传 `{"providerId":"h3Omni","modelId":"h3-dwd","resolution":"","ratio":"","generateAudio":true}`。DWD 至少接一张首帧或尾帧，可同时接两张。独立参考图需要用 Omni，或按用户意图移除参考图连线后再生成。
- DWD 的 `generateAudio` 默认为 `true`。只有明确要求静音时才设 `false`，复用旧节点时通过 `node:getConfig` 核对开关。填写音轨参数不需要另外附声音文件。最近任务的回执在 `preparation.generateAudio` 显示实际选项。
- 本次新生成未指定输出尺寸时，先试跑约 480p。切换到 H3 模型会清除上个模型的尺寸和画幅。复用同模型的旧节点时，用 `node:setConfig` 传 `{"resolution":"","ratio":""}` 恢复按素材推断。Omni 和 DWD 均可传 `16:9`、`9:16`、`1:1` 或自定义比例。DWD 自定义画幅与尺寸需要 Bridge 0.28.0。
- 用户明确指定分辨率或要求升格时，选择对应预设或填 `resolution`，例如 `576x1024`、`700x700`。宽高决定画幅。通过所选模型实测预算校验的偶数尺寸原样交付，奇数边对齐到最近偶数，原因在回执中。
- 按原顺序提交全部原图，Bridge 在任务副本等比缩放。Omni 和 DWD 各自用实测资源档位校验，DWD 的首尾帧像素预算按请求的内部渲染面积计算。遇到超限时读 Bridge 返回的触发项与建议尺寸。需要改变用户明确指定的尺寸时，先请用户选择建议尺寸再提交。
- Windows 正式 Bridge 的 Omni 普通视频和 DWD 默认交付 124 帧、24 fps 的有声 MP4，带 32 kHz 立体声 H3 生成音轨。仅提交图片即可生成声音。超过 180 秒标为慢速，600 秒是实测档位的准入估算上限。
- 参考图从 1 编号，首尾帧不占编号。需调整次序时，将 `inputs.referenceImages` 中每项的 `source`、`sourceHandle` 按目标顺序组成完整 `order`，调用 `node:setReferenceOrder`。先排图，再调 `node:setPrompt`，例如 `{"prompt":"让 {{ref 1}} 中的人物沿 {{ref 2}} 中的小路前行"}`。H3 适配器按该顺序传为 `<Picture 1>`、`<Picture 2>`。
- 需要出片时调一次 `node:generateVideo({})`，随后间隔查询 `node:getGenerationStatus({})`，记录 `task.taskId`。`status: "running"` 表示页面正在生成或恢复。原任务的 `task.state` 为 `succeeded` 且已有 `outputs.video.value.url` 时，读取成片，再用 `node:getConfig({})` 的 `preparation` 核对成片尺寸、内部渲染尺寸、调整原因及慢速标记。重开画布后页面状态可能是 `idle`，继续用原 `task.taskId`、`task.state` 和输出核对结果。失败时读取 `error`，已有输出可能来自上一版。接单结果未知时先复查原任务，用户要求停止时才调用 `node:cancelGeneration`。
