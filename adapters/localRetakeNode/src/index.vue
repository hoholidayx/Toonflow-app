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
          <button type="button" :disabled="busy || (!data.pending && !source)" @click="generate">
            {{ data.pending ? "续查原任务" : data.versions.length ? "重新生成一版" : "重拍所选片段" }}
          </button>
          <span v-if="notice" role="status" aria-live="polite">{{ notice }}</span>
        </div>
        <div v-if="selected" class="actions">
          <label>版本<select :value="data.chosen" :disabled="busy" @change="chooseVersion">
            <option v-for="(version, i) in data.versions" :key="version.id" :value="version.id">版本 {{ i + 1 }} · {{ version.start }}–{{ version.end }} 秒</option>
          </select></label>
          <label>输出声音<select :value="selected.sound" :disabled="busy" @change="chooseSound">
            <option value="generated">H3 生成声</option><option value="original">保留选区原声</option><option value="silent">片段静音</option>
          </select></label>
          <button type="button" :disabled="busy" @click="join">回贴并另存完整视频</button>
        </div>
      </div>
    </template>
  </nodeSkeleton>
</template>

<script setup lang="ts">
import { computed, onScopeDispose, ref, watch } from "vue";
import { IconMovie } from "@tabler/icons-vue";
import { nodeSkeleton, useNode, useNodeInputs, type NodeHandle, type NodeMediaTaskStatus,
  type NodeMediaValue, type NodeVideoRequest } from "@toonflow/nodes-scaffold/runtime";
import { useNodePersistence, type NodePersistenceContext } from "@toonflow/nodes-scaffold/nodeDocument";
import { joinShot, prepareShot, renderSound, type RetakeMode, type Selection, type SoundMode } from "./shotMedia";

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
const busy = ref(false);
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
async function work(action: (context: NodePersistenceContext) => Promise<void>) {
  if (busy.value) return;
  busy.value = true;
  notice.value = "";
  try {
    const context = persistence?.();
    if (!context) throw new Error("请先保存画布并选择工作区");
    await action(context);
  } catch (error) {
    if (!lifetime.signal.aborted) mediaError(error);
  } finally { busy.value = false; }
}
function setOutputs(version: Version) {
  const media = (url: string) => ({ dataType: "VIDEO" as const, value: { url, mimeType: "video/mp4" } });
  outputs.value.video = media(version.tracks[version.sound] ?? version.raw);
  const full = version.joined[version.sound];
  if (full) outputs.value.fullVideo = media(full);
  else delete outputs.value.fullVideo;
}
function chooseVersion(event: Event) {
  const choice = (event.target as HTMLSelectElement).value;
  void work(async context => {
    const version = data.value.versions.find(item => item.id === choice);
    if (!version) return;
    data.value.chosen = choice;
    setOutputs(version);
    await context.save(lifetime.signal);
  });
}

async function makePending(context: NodePersistenceContext) {
  if (!source.value || !data.value.prompts[data.value.mode]?.trim()) throw new Error("请连接原片并填写提示词");
  const shot = { source: source.value.url, start: data.value.start, end: data.value.end };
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
  if (pending.directory !== context.directory || pending.canvasPath !== context.canvasPath || pending.nodeId !== id) {
    throw new Error("请在提交任务的原画布和工作区续查");
  }
  let status: NodeMediaTaskStatus | undefined;
  const options = { taskId: pending.id, nodeId: id, canvasPath: context.canvasPath, onStatus(value: NodeMediaTaskStatus) {
    current(context);
    if ((value.nodeId && value.nodeId !== id) || (value.canvasPath && value.canvasPath !== context.canvasPath)) throw new Error("任务归属不符");
    status = value;
    const stage = (value.providerData as { stage?: string } | undefined)?.stage;
    if (stage && stages[stage]) notice.value = stages[stage]!;
  } };
  const start = () => ai.generateVideo(pending.request, lifetime.signal, options);
  notice.value = recover ? "正在续查原任务" : "正在提交已保存的重拍任务";
  try {
    const results = recover ? await ai.resumeMedia(context.directory, pending.id, lifetime.signal, options).catch(error => {
      if (status?.result?.code !== 404) throw error;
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
    if (status?.state === "failed" || status?.state === "cancelled" || (error as { mediaTaskRejected?: boolean })?.mediaTaskRejected) {
      delete data.value.pending;
      await context.save(lifetime.signal);
    }
    throw error;
  }
}

function generate() {
  void work(async context => {
    const existing = data.value.pending;
    const pending = existing ?? await makePending(context);
    if (existing) await context.save(lifetime.signal);
    current(context);
    await waitForShot(context, pending, !!existing);
  });
}
watch(() => persistence?.()?.canvasPath, path => {
  if (path && data.value.pending?.canvasPath === path) generate();
}, { immediate: true, flush: "post" });

function chooseSound(event: Event) {
  const sound = (event.target as HTMLSelectElement).value as SoundMode;
  void work(async context => {
    const version = selected.value;
    if (!version || !["generated", "original", "silent"].includes(sound)) return;
    const path = version.tracks[sound] ?? await renderSound(await ffmpeg(lifetime.signal), version, version.raw, sound,
      `${version.folder}/${crypto.randomUUID()}.mp4`, lifetime.signal);
    current(context);
    version.tracks[sound] = path;
    version.sound = sound;
    setOutputs(version);
    await context.save(lifetime.signal);
  });
}
function join() {
  void work(async context => {
    const version = selected.value;
    if (!version) return;
    const sound = version.sound;
    if (!version.joined[sound]) {
      const path = `${version.folder}/${crypto.randomUUID()}.mp4`;
      notice.value = "正在回贴并核对时长";
      await joinShot(await ffmpeg(lifetime.signal), version, version.tracks[sound] ?? version.raw, path, lifetime.signal);
      current(context);
      version.joined[sound] = path;
    }
    setOutputs(version);
    await context.save(lifetime.signal);
    notice.value = "完整视频已保存到回贴成片输出";
  });
}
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
