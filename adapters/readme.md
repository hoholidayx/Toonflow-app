# H3 Omni 与 DWD 的 Toonflow 接入

| 组件 | 版本或技能标识 | 在 Toonflow 中的入口 |
| --- | --- | --- |
| [H3 Omni / DWD 适配器](h3Omni.ts) | 1.9.1 | 在媒体供应商中导入，配置 ComfyBridge 地址和凭据。 |
| [首尾帧＋参考图](frameReferenceVideoNode/readme.md) | 1.6.1 | 在插件开发工具中构建节点目录，从节点安装入口导入 `frameReferenceVideoNode.umd.js`。 |
| [本地片段重拍](localRetakeNode/readme.md) | 1.1.0 | 同样构建并导入 `localRetakeNode.umd.js`。NAS 提供 FFmpeg，Bridge 需启用目标重拍档位。 |
| [H3 视频操作 skill](h3OmniVideo.md) | `toonflow-h3-video` 1.6.1 | 在插件市场的「安装本地插件」入口直接选择此 Markdown 文件，在全局技能中启用。 |

## 内置 Agent 与外部客户端

在受信任的 HTTPS 页面打开目标工作区及画布。NAS 正式页面为 `https://192.168.31.250/`，外部 HTTP MCP 端点为 `https://192.168.31.250/mcp`。内置 Agent 使用会话绑定的画布。视频制作大师通过 SSH 调用 NAS 容器内的官方 stdio 桥，其他外部客户端可使用「设置 → MCP」提供的实例配置。[官方 MCP 接入与鉴权说明](../packages/mcp/README.md)

外部客户端调用 `getAppState({})`，在 `connections` 中找到目标页面。将该项的 `id`、`state.directory`、`state.canvasId` 分别填入后续画布调用的 `target.connectionId`、`target.directory`、`target.canvasId`。页面刷新或重连后重新取值。

内置 Agent 可以读取已启用的全局技能。外部客户端可用 MCP 的 `resources/list` 找到 `toonflow-h3-video/SKILL.md`，把返回的 URI 传给 `resources/read`。若客户端支持本地 Agent Skills，也可把同一份 [h3OmniVideo.md](h3OmniVideo.md) 保存为客户端技能目录内的 `toonflow-h3-video/SKILL.md`。

添加节点前调用 `getCanvas({"include":["nodeTypes"]})`，将返回的 `availableNodeTypes[].type` 原样传入 `addNode`。使用 `getNodeTools` 发现实例支持的操作，用 `connectNodes` 接素材，再用 `nodeTools` 调用。生成权限来自画布顶部的节点工具控制。需要委托内置模型时，宿主另提供 `runAgent`。[视频操作 skill 与完整 MCP 示例](h3OmniVideo.md)

## 兼容性与隔离验收

两个节点在 NAS 通过插件开发工具构建，经正常安装入口加载。扩展版本 `e53ea73` 的隔离验收覆盖工具发现、参数读写、连线、参考图顺序、选区及失败状态。全局技能可由内置 Agent 枚举，也可通过 MCP 资源读取。

HTTPS 迁移时，在隔离实例用同一构建对照了局域网 HTTP 和受信 HTTPS。HTTP 页面复现五项读取报 `digest` 错误，HTTPS 页面验证了分页、无效游标和 `addNode` 的完整类型提示。正式验收通过视频制作大师已有的 MCP 配置，从机器人画布读出 8 个节点、6 条连线及生成节点的 7 个函数。出片核对沿用首次联调的成功任务。

## 正式实例升级与核验

宿主镜像基于官方 `v2.0.12 / 2112d7c`，已批准的宿主差异为 UUID 兼容修复 `2bc8833` 和 `addNode` 无效类型提示 `1584ba2`。浏览器在 HTTPS 下使用原生 Web Crypto 计算查询游标。旧局域网 HTTP 入口对页面导航返回 307，对 `/api`、`/mcp` 和写请求返回 403 并给出新地址。直接使用 HTTP MCP 的客户端需将端点改为 HTTPS。

先在目标 Bridge 验收实测尺寸与素材预算，再导入 H3 Omni / DWD 适配器 1.9.1、安装首尾帧节点 1.6.1，最后经本地插件入口更新同名技能 1.6.1。省略尺寸时，支持画幅选择的 Windows Bridge 按画幅试跑约 480p。Omni 的实测画幅能力不可用时，指定画幅的请求会提示填写成片宽×高。能力查询失败时，任务在提交前结束并显示原因。已打开的画布可在当前任务结束、保存后重新打开，以加载新脚本。外部客户端沿用实例「设置 → MCP」中的开关和凭证。

Windows 正式 Bridge 0.27.1 可通过同一个供应商选择 `h3-omni` 或 `h3-dwd`。DWD 使用单首帧、单尾帧或两帧，固定两步，`generateAudio` 默认开启，关闭时交付静音 MP4。独立参考图用 Omni，重拍节点继续选择自己的模型。用 `node:getGenerationStatus` 查询任务状态和成片，用 `node:getConfig` 的 `preparation` 查看实际尺寸、内部渲染尺寸及调整原因。

正式 Windows Bridge 0.25.1 恢复了普通 H3 Omni 视频的默认生成音轨。单帧引导、纯参考和混合参考沿用当前 Toonflow 请求参数，交付规格为 124 帧、24 fps 和 32 kHz 立体声。此次带声实测覆盖横屏 864×486 和显式竖屏 720×1280，其他档位沿用此前的实测资源配置。重拍使用支持 `h3-omni-retake-v1` 的 Bridge 实例。[Bridge 发布记录](https://github.com/hoholidayx/ComfyImageBridge/commit/d591db646702e1966e9777c36ff8e666d47023c9)

读取 `GET /api/nodes/get` 核对节点的 `version`、`enabled` 和 `loadError`。从每项的 `url` 下载脚本，核对 SHA-256 与发布产物一致。在 MCP 中用 `resources/list`、`resources/read` 读取技能并比对源文件。在已连接的画布上用 `getNodeTools` 和 `node:getConfig` 核对已发布的预设及约 480p 试跑入口，用 `node:getGenerationStatus` 确认验收成片对应的任务。需要回退时，经各自安装入口恢复上一版节点、适配器和技能。
