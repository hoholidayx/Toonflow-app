# H3 Omni 的 Toonflow 接入

| 组件 | 版本或技能标识 | 在 Toonflow 中的入口 |
| --- | --- | --- |
| [H3 Omni 适配器](h3Omni.ts) | 1.5.0 | 在媒体供应商中导入，配置 ComfyBridge 地址和凭据。 |
| [首尾帧＋参考图](frameReferenceVideoNode/readme.md) | 1.2.0 | 在插件开发工具中构建节点目录，从节点安装入口导入 `frameReferenceVideoNode.umd.js`。 |
| [本地片段重拍](localRetakeNode/readme.md) | 1.1.0 | 同样构建并导入 `localRetakeNode.umd.js`。NAS 提供 FFmpeg，Bridge 需启用目标重拍档位。 |
| [H3 Omni 视频操作 skill](h3OmniVideo.md) | `toonflow-h3-video` | 在插件市场的「安装本地插件」入口直接选择此 Markdown 文件，在全局技能中启用。 |

## 内置 Agent 与外部客户端

局域网部署从受信任的 HTTPS 页面打开目标工作区及画布。NAS 正式入口为 `https://192.168.31.250/`。内置 Agent 使用已启用的画布工具。外部客户端在「设置 → MCP」开启连接，复制当前实例的 HTTP 或 stdio 配置，调用 `getAppState({})` 取得目标页面。重新打开页面后，使用新连接的 `connectionId` 和该页的工作区、画布。视频制作大师通过 SSH 调用 NAS 容器里的官方 stdio 桥。[官方 MCP 接入与鉴权说明](../packages/mcp/README.md)

内置 Agent 可以读取已启用的全局技能。外部客户端可用 MCP 的 `resources/list` 找到 `toonflow-h3-video/SKILL.md`，把返回的 URI 传给 `resources/read`。若客户端支持本地 Agent Skills，也可把同一份 [h3OmniVideo.md](h3OmniVideo.md) 保存为客户端技能目录内的 `toonflow-h3-video/SKILL.md`。

添加节点前调用 `getCanvas({"include":["nodeTypes"]})`，将返回的 `availableNodeTypes[].type` 原样传入 `addNode`。使用 `getNodeTools` 发现实例支持的操作，用 `connectNodes` 接素材，再用 `nodeTools` 调用。生成权限来自画布顶部的节点工具控制。需要委托内置模型时，宿主另提供 `runAgent`。[视频操作 skill 与完整 MCP 示例](h3OmniVideo.md)

## 兼容性与隔离验收

以上版本在 NAS 上以官方 Toonflow `v2.0.12`（`2112d7c`）和已批准的局域网 HTTP UUID 兼容修复 `2bc8833` 为宿主基线，通过插件开发工具构建，再经正常安装入口加载。隔离浏览器画布经外部 MCP 验证了两个节点的工具发现、参数读写、连线、参考图顺序、选区及失败状态。技能通过全局安装后可由内置 Agent 枚举，也可通过 MCP 资源读取。真实 GPU 出片和成片回贴属于带后端的验收阶段。

## 正式实例升级与核验

宿主镜像基于官方 `v2.0.12 / 2112d7c`，已批准的宿主差异为 UUID 兼容修复 `2bc8833` 和 `addNode` 无效类型提示 `1584ba2`。浏览器在 HTTPS 下使用原生 Web Crypto 计算查询游标。旧局域网 HTTP 入口对页面导航返回 307，对 `/api`、`/mcp` 和写请求返回 403 并给出新地址。直接使用 HTTP MCP 的客户端需将端点改为 HTTPS。

通过节点安装入口依次更新上表两个 UMD，再通过本地插件入口安装技能。已打开的画布可在当前任务结束、保存后重新打开，以加载新脚本。外部客户端沿用实例「设置 → MCP」中的开关和凭证。

读取 `GET /api/nodes/get` 核对节点的 `version`、`enabled` 和 `loadError`。从每项的 `url` 下载脚本，核对 SHA-256 与发布产物一致。在本机管理入口读取 `GET /api/skills/read?name=toonflow-h3-video`，核对返回的 `data.content` 与技能源文件一致。需要回退时，通过节点安装入口装回原版本，并在全局技能管理中停用对应技能。
