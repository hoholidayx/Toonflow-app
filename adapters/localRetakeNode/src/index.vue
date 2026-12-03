<template>
  <nodeSkeleton v-bind="nodeProps" v-model:bottomVisible="node.selected" :topVisible="node.selected"
    :fullscreenVisible="false" :processing="busy" :bottomWidth="590" :downloadUrl="clipUrl">
    <div class="previews nodrag nopan">
      <figure v-if="sourceUrl"><figcaption>原片</figcaption>
        <video ref="sourcePlayer" :src="sourceUrl" controls playsinline preload="metadata" aria-label="原片" />
      </figure>
      <figure v-if="clipUrl"><figcaption>重拍片段</figcaption>
        <video :src="clipUrl" controls playsinline preload="metadata" aria-label="重拍版本" />
      </figure>
    </div>
    <template #bottom>
      <div class="editor nodrag nopan nowheel" @keydown.stop>
        <fieldset :disabled="busy || !!data.pending">
          <legend>重拍选区（4–15 秒）</legend>
          <label>重拍方式
            <select v-model="data.mode"><option value="recreate">原片复刻</option><option value="transfer">动作迁移</option></select>
          </label>
          <div class="range">
            <label>起点（秒）<input v-model.number="data.start" type="number" min="0" step="any" /></label>
            <button type="button" :disabled="!sourceUrl" @click="markTime('start')">用播放位置作起点</button>
            <label>终点（秒）<input v-model.number="data.end" type="number" min="0" step="any" /></label>
            <button type="button" :disabled="!sourceUrl" @click="markTime('end')">用播放位置作终点</button>
          </div>
          <label>提示词<textarea v-model="data.prompts[data.mode]" rows="3" /></label>
        </fieldset>
        <div class="actions">
          <button type="button" :disabled="busy || (!data.pending && !source)" @click="fromPanel(generate)">
            {{ data.pending ? "续查原任务" : data.versions.length ? "重新生成一版" : "重拍所选片段" }}
          </button>
          <span v-if="notice" role="status" aria-live="polite">{{ notice }}</span>
        </div>
        <div v-if="selected" class="actions">
          <label>版本<select :value="data.chosen" :disabled="busy" @change="chooseVersion(($event.target as HTMLSelectElement).value).catch(mediaError)">
            <option v-for="(version, i) in data.versions" :key="version.id" :value="version.id">版本 {{ i + 1 }} · {{ version.start }}–{{ version.end }} 秒</option>
          </select></label>
          <label>输出声音<select :value="selected.sound" :disabled="busy" @change="fromPanel(() => updateOutput('setSound', ($event.target as HTMLSelectElement).value as SoundMode))">
            <option value="generated">H3 生成声</option><option value="original">保留选区原声</option><option value="silent">片段静音</option>
          </select></label>
          <button type="button" :disabled="busy" @click="fromPanel(() => updateOutput('joinVideo'))">回贴并另存完整视频</button>
        </div>
      </div>
    </template>
  </nodeSkeleton>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { IconMovie } from "@tabler/icons-vue";
import { nodeSkeleton, nodeTools, useNode, useNodeInputs, z, type NodeHandle, type NodeMediaTaskStatus,
  type NodeMediaValue, type NodeVideoRequest } from "@toonflow/nodes-scaffold/runtime";
import { useNodePersistence, type NodePersistenceContext } from "@toonflow/nodes-scaffold/nodeDocument";
import { joinShot, prepareShot, renderSound, validateSelection, type RetakeMode, type Selection, type SoundMode } from "./shotMedia";

defineOptions({
  inheritAttrs: false, icon: IconMovie,
  handles: [
    { id: "source", type: "target", dataType: "VIDEO", label: "原片" },
    { id: "subject", type: "target", dataType: "IMAGE", label: "主体参考图" },
    { id: "first", type: "target", dataType: "IMAGE", label: "首帧" },
    { id: "last", type: "target", dataType: "IMAGE", label: "尾帧" },
    { id: "audio", type: "target", dataType: "AUDIO", label: "参考音频" },
    { id: "video", type: "source", dataType: "VIDEO", label: "重拍片段" },
    { id: "fullVideo", type: "source", dataType: "VIDEO", label: "回贴成片" },
  ] satisfies NodeHandle[],
});

type Version = Selection & { id: string; folder: string; raw: string; sound: SoundMode;
  tracks: Partial<Record<SoundMode, string>>; joined: Partial<Record<SoundMode, string>> };
type Pending = Selection & { id: string; folder: string; directory: string; canvasPath: string; nodeId: string; request: NodeVideoRequest };
type RetakeData = { mode: RetakeMode; start: number; end: number; prompts: Record<RetakeMode, string>;
  pending?: Pending; versions: Version[]; chosen?: string };
type OutputTask = { name: "setSound" | "joinVideo"; versionId: string; sound: SoundMode;
  status: "running" | "succeeded" | "failed"; path?: string; error?: string };

const { id, node, nodeProps, nodeEvent, outputs, files, ai, ffmpeg } = useNode({ label: "本地片段重拍" });
const { getTargetValues, getConnectionValues } = useNodeInputs();
const persistence = useNodePersistence();
const data = computed(() => node.data as unknown as RetakeData);
data.value.mode ??= "recreate";
data.value.start ??= 0;
data.value.end ??= 5;
data.value.prompts ??= {
  recreate: "根据 <Video 1> 复刻整段镜头，保留动作节奏、机位和镜头运动，以 <Picture 1> 为画面参考。",
  transfer: "让 <Picture 1> 中的主体完成 <Video 1> 的动作，保留目标主体的外观，并匹配原片镜头运动。",
};
data.value.versions ??= [];
if (data.value.pending && data.value.pending.nodeId !== id) delete data.value.pending;

const lifetime = new AbortController();
onScopeDispose(() => lifetime.abort());
const operation = ref<"generateVideo" | "selectVersion" | OutputTask["name"]>();
const busy = computed(() => !!operation.value);
const postprocess = ref<OutputTask>();
const status = ref<"idle" | "running" | "succeeded" | "failed">(data.value.versions.length && !data.value.pending ? "succeeded" : "idle");
const generationError = ref("");
const providerStage = ref("");
const notice = ref("");
const selected = computed(() => data.value.versions.find(item => item.id === data.value.chosen));
const sourcePlayer = ref<HTMLVideoElement>();
const mediaError = (error: unknown) => { notice.value = error instanceof Error ? error.message : String(error); };
const source = computed(() => {
  const item = getTargetValues(id, "source")[0];
  return item?.dataType === "VIDEO" ? item.value : undefined;
});
const sourceUrl = files.useFileUrl(source, mediaError);
const clipUrl = files.useFileUrl(computed(() => outputs.value.video?.dataType === "VIDEO" ? outputs.value.video.value : undefined), mediaError);
nodeEvent.on("canConnect", (edge, context) => !!edge.targetHandle && getConnectionValues(edge.targetHandle, edge, context).length <= 1);

function markTime(field: "start" | "end") {
  if (sourcePlayer.value) data.value[field] = Number(sourcePlayer.value.currentTime.toFixed(6));
}
function reference(port: string): NodeMediaValue | undefined {
  const items = getTargetValues(id, port);
  if (!items.length) return;
  const item = items[0]!;
  if (items.length !== 1 || !item.value || typeof item.value !== "object") throw new Error("请检查输入端口的素材连接");
  return item.value;
}
function current(context: NodePersistenceContext) {
  lifetime.signal.throwIfAborted();
  const next = persistence?.();
  if (context.directory !== next?.directory || context.canvasPath !== next.canvasPath) throw new Error("画布或工作区已切换");
}
function contextForWork() {
  if (busy.value) throw new Error("节点正在处理其他操作");
  const context = persistence?.();
  if (!context) throw new Error("请先保存画布并选择工作区");
  return context;
}
async function work<T>(name: NonNullable<typeof operation.value>, action: (context: NodePersistenceContext) => Promise<T>, context = contextForWork()) {
  operation.value = name;
  notice.value = "";
  try {
    return await action(context);
  } finally { operation.value = undefined; }
}
function setOutputs(version: Version) {
  const media = (url: string) => ({ dataType: "VIDEO" as const, value: { url, mimeType: "video/mp4" } });
  outputs.value.video = media(version.tracks[version.sound] ?? version.raw);
  const full = version.joined[version.sound];
  if (full) outputs.value.fullVideo = media(full);
  else delete outputs.value.fullVideo;
}
function chooseVersion(choice: string) {
  return work("selectVersion", async context => {
    const version = data.value.versions.find(item => item.id === choice);
    if (!version) throw new Error("找不到指定版本，请查看 getGenerationStatus");
    data.value.chosen = choice;
    setOutputs(version);
    await context.save(lifetime.signal);
    return { versionId: choice, outputs: outputs.value };
  });
}

async function makePending(context: NodePersistenceContext, sourcePath: string) {
  const shot = { source: sourcePath, start: data.value.start, end: data.value.end };
  const mode = data.value.mode;
  const prompt = data.value.prompts[mode].trim();
  const inputs = { subject: reference("subject"), first: reference("first"), last: reference("last"), audio: reference("audio") };
  const workspace = files.getWorkspaceFiles();
  const media = await ffmpeg(lifetime.signal);
  current(context);
  const requestId = crypto.randomUUID();
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error("节点 ID 无法用于素材目录");
  const folder = `assets/${id}/${requestId}`;
  const catalog = await ai.getMediaModels(lifetime.signal);
  if (!catalog.some(model => model.type === "video" && model.providerId === "h3Omni" && model.modelId === "h3-omni-retake")) {
    throw new Error("请先安装带有本地片段重拍模型的 H3 Omni 供应商");
  }
  current(context);
  for (const parent of ["assets", `assets/${id}`]) {
    await workspace.mkdir(parent).catch((error: { response?: { data?: { data?: { code?: string } } } }) => {
      if (error.response?.data?.data?.code !== "EEXIST") throw error;
    });
  }
  await workspace.mkdir(folder);
  notice.value = "正在截取参考素材";
  const prepared = await prepareShot(media, shot, mode, inputs, folder, lifetime.signal);
  current(context);
  const pending: Pending = { ...shot, id: requestId, nodeId: id, directory: context.directory, canvasPath: context.canvasPath, folder,
    request: { ...prepared, directory: context.directory, outputDirectory: folder, prompt, providerId: "h3Omni", modelId: "h3-omni-retake",
      other: { retakeMode: mode, requestKey: requestId } } };
  data.value.pending = pending;
  await context.save(lifetime.signal);
  return pending;
}

const stages: Record<string, string> = {
  queued: "Bridge 排队中", dispatching: "正在派发", submitted: "已交给 ComfyUI", running: "正在生成",
  collecting: "正在取片", thermal_cooldown: "GPU 正在降温，原任务继续排队", external_gpu_busy: "检测到其他 GPU 活动",
  unknown: "提交状态待确认，可续查原任务", backend_unavailable: "等待后端就绪",
};

async function waitForShot(context: NodePersistenceContext, pending: Pending, recover: boolean) {
  let taskStatus: NodeMediaTaskStatus | undefined;
  const options = { taskId: pending.id, nodeId: id, canvasPath: context.canvasPath, onStatus(value: NodeMediaTaskStatus) {
    current(context);
    if ((value.nodeId && value.nodeId !== id) || (value.canvasPath && value.canvasPath !== context.canvasPath)) throw new Error("任务归属不符");
    taskStatus = value;
    const stage = (value.providerData as { stage?: string } | undefined)?.stage;
    if (typeof stage === "string") providerStage.value = stage;
    if (stage && stages[stage]) notice.value = stages[stage]!;
  } };
  const start = () => ai.generateVideo(pending.request, lifetime.signal, options);
  notice.value = recover ? "正在续查原任务" : "正在提交已保存的重拍任务";
  try {
    const results = recover ? await ai.resumeMedia(context.directory, pending.id, lifetime.signal, options).catch(error => {
      if (taskStatus?.result?.code !== 404) throw error;
      current(context);
      return start();
    }) : await start();
    current(context);
    const result = results[0];
    if (!result || result.mediaType !== "video") throw new Error("供应商未返回重拍视频");
    const version = data.value.versions.find(item => item.id === pending.id) ?? {
      id: pending.id, source: pending.source, start: pending.start, end: pending.end, folder: pending.folder,
      raw: result.path, sound: "generated" as const, tracks: { generated: result.path }, joined: {},
    };
    if (!data.value.versions.some(item => item.id === pending.id)) data.value.versions.push(version);
    data.value.chosen = version.id;
    setOutputs(version);
    delete data.value.pending;
    try { await context.save(lifetime.signal); }
    catch (error) { data.value.pending = pending; throw error; }
    notice.value = "重拍片段已保存";
  } catch (error) {
    current(context);
    if (taskStatus?.state === "failed" || taskStatus?.state === "cancelled" || (error as { mediaTaskRejected?: boolean })?.mediaTaskRejected) {
      delete data.value.pending;
      await context.save(lifetime.signal);
    }
    throw error;
  }
}

function generate() {
  if (operation.value === "generateVideo") return { status: "running", taskId: data.value.pending?.id };
  const context = contextForWork();
  const existing = data.value.pending;
  const sourcePath = source.value?.url ?? "";
  if (existing) {
    if (existing.directory !== context.directory || existing.canvasPath !== context.canvasPath || existing.nodeId !== id) throw new Error("请在原画布和工作区续查");
  } else {
    if (!sourcePath || !data.value.prompts[data.value.mode]?.trim()) throw new Error("请连接原片并填写提示词");
    validateSelection(data.value.start, data.value.end);
    if (data.value.mode === "transfer" && !reference("subject")) throw new Error("动作迁移需要一张目标主体图");
  }
  status.value = "running";
  generationError.value = "";
  providerStage.value = "";
  void work("generateVideo", async context => {
    const pending = existing ?? await makePending(context, sourcePath);
    if (existing) await context.save(lifetime.signal);
    current(context);
    await waitForShot(context, pending, !!existing);
    status.value = "succeeded";
  }, context).catch(error => {
    if (lifetime.signal.aborted) return;
    mediaError(error);
    status.value = "failed";
    generationError.value = notice.value;
  });
  return { status: "running", taskId: existing?.id };
}
function fromPanel(action: () => unknown) {
  try { action(); }
  catch (error) { mediaError(error); }
}
watch(() => persistence?.()?.canvasPath, path => {
  if (path && data.value.pending?.canvasPath === path) fromPanel(generate);
}, { immediate: true, flush: "post" });

function updateOutput(name: OutputTask["name"], requestedSound?: SoundMode) {
  const version = selected.value;
  if (!version) throw new Error("请先选择重拍版本");
  const sound = requestedSound ?? version.sound;
  const active = postprocess.value;
  if (operation.value === name && active?.versionId === version.id && active.sound === sound) return active;
  const context = contextForWork();
  const ticket: OutputTask = { name, versionId: version.id, sound, status: "running" };
  postprocess.value = ticket;
  void work(name, async context => {
    if (name === "setSound") {
      const path = version.tracks[sound] ?? await renderSound(await ffmpeg(lifetime.signal), version, version.raw, sound,
        `${version.folder}/${crypto.randomUUID()}.mp4`, lifetime.signal);
      current(context);
      version.tracks[sound] = path;
      version.sound = sound;
    } else if (!version.joined[sound]) {
      const path = `${version.folder}/${crypto.randomUUID()}.mp4`;
      notice.value = "正在回贴并核对时长";
      await joinShot(await ffmpeg(lifetime.signal), version, version.tracks[sound] ?? version.raw, path, lifetime.signal);
      current(context);
      version.joined[sound] = path;
    }
    setOutputs(version);
    await context.save(lifetime.signal);
    if (name === "joinVideo") notice.value = "完整视频已保存到回贴成片输出";
    postprocess.value = { ...ticket, status: "succeeded", path: name === "joinVideo" ? version.joined[sound] : version.tracks[sound] };
  }, context).catch(error => {
    if (lifetime.signal.aborted) return;
    mediaError(error);
    postprocess.value = { ...ticket, status: "failed", error: notice.value };
  });
  return ticket;
}

const modeSchema = z.enum(["recreate", "transfer"]);
function getConfig() {
  const { mode, start, end, prompts } = data.value;
  const inputs = Object.fromEntries(["source", "subject", "first", "last", "audio"].map(port => {
    const item = getTargetValues(id, port)[0];
    return [port, item ? { source: item.source, sourceHandle: item.sourceHandle, ready: !!item.value } : null];
  }));
  return { config: { providerId: "h3Omni", modelId: "h3-omni-retake", mode, start, end }, prompts: { ...prompts }, inputs };
}
function editable() {
  if (busy.value || data.value.pending) throw new Error("请等待当前操作结束，未决任务可续查");
}
nodeTools.register({
  name: "getConfig", description: "读取重拍方式、选区秒数、两个模式的提示词、固定模型及五个输入端口。",
  parameters: z.strictObject({}), execute: getConfig,
});
nodeTools.register({
  name: "setConfig", description: "设置重拍模式和原片选区的起止秒。选区长 4–15 秒，transfer 生成时需要主体图。",
  parameters: z.strictObject({ mode: modeSchema.optional(), start: z.number().nonnegative().optional(), end: z.number().positive().optional() }),
  execute(args) {
    editable();
    const start = args.start ?? data.value.start;
    const end = args.end ?? data.value.end;
    validateSelection(start, end);
    Object.assign(data.value, { mode: args.mode ?? data.value.mode, start, end });
    return getConfig().config;
  },
});
nodeTools.register({
  name: "setPrompt", description: "设置指定重拍模式的提示词，省略 mode 时写入当前模式。<Video 1>、<Picture 1>、<Audio 1> 分别引用动作、主体、声音。",
  parameters: z.strictObject({ prompt: z.string(), mode: modeSchema.optional() }),
  execute({ mode = data.value.mode, prompt }) {
    editable();
    data.value.prompts[mode] = prompt;
    return { mode, prompt };
  },
});
nodeTools.register({
  name: "generateVideo", description: "后台重拍并立即返回。已有未决任务时续查同一 ID，完成后再次调用会新建一个版本。",
  parameters: z.strictObject({}), execute: generate,
});
nodeTools.register({
  name: "getGenerationStatus", description: "读取重拍状态、未决任务 ID、Bridge 阶段、错误、版本和输出。选声或回贴的结果见 postprocess.status、path 或 error。",
  parameters: z.strictObject({}),
  execute() {
    return { status: status.value, operation: operation.value, taskId: data.value.pending?.id, resumable: !!data.value.pending,
      stage: providerStage.value, message: notice.value, error: generationError.value, postprocess: postprocess.value, chosen: data.value.chosen,
      versions: data.value.versions.map(({ id, start, end, sound }) => ({ id, start, end, sound })), outputs: outputs.value };
  },
});
nodeTools.register({
  name: "selectVersion", description: "选用 getGenerationStatus 返回的历史版本 ID，并更新两个输出端口。",
  parameters: z.strictObject({ versionId: z.string().min(1) }), execute: ({ versionId }) => chooseVersion(versionId),
});
nodeTools.register({
  name: "setSound", description: "后台给当前版本选择生成声、原声或静音。查询 getGenerationStatus 的 postprocess，成功后 video 指向已保存的片段。",
  parameters: z.strictObject({ sound: z.enum(["generated", "original", "silent"]) }), execute: ({ sound }) => updateOutput("setSound", sound),
});
nodeTools.register({
  name: "joinVideo", description: "后台把当前版本按已选声音回贴并另存。查询 getGenerationStatus 的 postprocess，成功后 fullVideo 指向成片。同版本同声音复用已保存的结果。",
  parameters: z.strictObject({}), execute: () => updateOutput("joinVideo"),
});
</script>

<style scoped>
.previews { display: flex; align-items: center; min-height: 120px; gap: 4px; }
.previews figure { flex: 1; min-width: 0; margin: 0; }
.previews figcaption { font-size: 12px; }
.previews video { display: block; width: 100%; max-height: 250px; object-fit: contain; }
.editor { display: grid; gap: 10px; padding: 12px; background: var(--el-bg-color); border-radius: 8px; }
.editor fieldset { display: grid; gap: 8px; padding: 0; margin: 0; border: 0; }
.editor label { display: grid; gap: 3px; font-size: 12px; }
.range, .actions { display: flex; align-items: end; flex-wrap: wrap; gap: 8px; }
.range input { width: 88px; }
.editor textarea { resize: vertical; }
.editor select, .editor input, .editor textarea, .editor button { color: var(--el-text-color-primary); background: var(--el-bg-color); border: 1px solid var(--el-border-color); border-radius: 4px; padding: 5px 7px; }
.editor button:enabled { cursor: pointer; }
.editor button:disabled { opacity: 0.55; }
</style>
