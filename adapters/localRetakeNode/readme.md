# 本地片段重拍

使用 Toonflow 插件开发工具构建本目录，从节点安装入口导入 `localRetakeNode.umd.js`。媒体供应商使用 `h3Omni.ts` 1.5.0，配置对应 Bridge 的地址和调用凭据。在画布添加「本地片段重拍」，连接「原片」端口。原片及参考素材均来自当前工作区。

- 以秒填写起点和终点，也可用原片播放器定位并标记。一次处理一个连续的 4–15 秒选区，按 24 fps 取最近的整数帧。
- 「原片复刻」默认从选区提取首帧、中间参考图和尾帧。分别连接图片即可替换。「动作迁移」连接目标主体图，可选连接目标首尾帧。两个模式分别保存可编辑的提示词。`<Picture 1>` 引用主体图，`<Video 1>` 引用整段动作，有参考声音时可使用 `<Audio 1>`。
- 外接参考音频从开头取用，较短时在末尾补静音。没有外接音频时使用原片选区的声音。生成后可在当前版本切换 H3 生成声、原声或静音。
- 比较不同版本后点击「回贴并另存完整视频」。节点的「重拍片段」和「回贴成片」分别可接后续节点。每个版本和声音选择保存独立文件，输出位于工作区的 `assets/<节点 ID>/`。
- 断线后重新打开原画布或点击「续查原任务」。节点和适配器共用提交前保存的请求 ID。明确重新生成时分配新 ID。

NAS 需要宿主提供的 FFmpeg。重拍模型为 `h3-omni-retake`，对应原生工作流 `h3-omni-retake-v1`。输出宽高按原片显示比例、以 768×448 的面积就近取 32 像素网格。Bridge 使用 `omni.retake_profiles` 校验具体尺寸和帧数，默认关闭。目标 GPU 性能与画质按实机验收记录放行。

## Agent 与 MCP

从 1.1.0 起，两个输出端口和面板操作也可通过画布工具访问。原片接 `source`，主体图、首尾帧和参考音频依次为 `subject`、`first`、`last`、`audio`。

| 节点函数 | 参数与结果 |
| --- | --- |
| `node:getConfig` | 无参数。返回固定模型、模式、选区、分模式提示词和各输入的连接状态。 |
| `node:setConfig` | 可传 `mode`、`start`、`end`。移动选区可在一次调用中提交两个端点，单位为秒。 |
| `node:setPrompt` | 传 `prompt`，可选 `mode` 为 `recreate` 或 `transfer`，默认写入当前模式。 |
| `node:generateVideo` | 无参数。后台开始预处理、提交或续查，已有未决任务时沿用其 ID。 |
| `node:getGenerationStatus` | 返回生成的 `status`、`taskId`（准备时可为空）、`resumable`、Bridge 的 `stage`、错误、`versions`、`chosen` 和 `outputs`。选声和回贴的进展单独见 `postprocess`。 |
| `node:selectVersion` | 传 `{"versionId":"已返回的版本 ID"}` 切换当前输出。 |
| `node:setSound` | 传 `sound` 为 `generated`、`original` 或 `silent`。立即取得回执，成功后片段在 `outputs.video.value.url`。 |
| `node:joinVideo` | 无参数。立即取得回执，回贴另存成功后，整片在 `outputs.fullVideo.value.url`。 |

选声和回贴时保持画布打开，通过 `node:getGenerationStatus` 核对 `postprocess` 的 `name`、`versionId` 和 `sound`。`status` 为 `succeeded` 时读取 `path`，为 `failed` 时读取 `error`。回到原画布可续查已保存的 H3 生成任务，生成成功后再次启动会创建新版本。连接设置和可安装的技能见 [H3 Omni 接入说明](../readme.md)。
