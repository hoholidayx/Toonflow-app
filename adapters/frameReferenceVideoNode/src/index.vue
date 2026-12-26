<template>
  <nodeSkeleton
    v-bind="nodeProps"
    v-model:bottomVisible="node.selected"
    :topVisible="node.selected"
    :fullscreenVisible="false"
    :processing="task.running.value"
    :bottomWidth="650"
    :mediaAspect="mediaAspect"
    :downloadUrl="videoUrl"
    :downloadName="outputVideo?.url.split('/').pop()">
    <div class="preview">
      <div class="inputLabels" aria-hidden="true">
        <span v-for="group in visibleGroups" :key="group.id">{{ group.label }}</span>
      </div>
      <video v-if="videoUrl" :key="videoUrl" :src="videoUrl" class="video nodrag nopan" controls playsinline preload="metadata"
        aria-label="生成视频预览" @loadedmetadata="updateMediaAspect" />
    </div>
    <template #bottom>
      <div class="settings nodrag nopan">
        <div class="inputs">
          <section v-for="group in visibleGroups" :key="group.id" class="inputGroup" :aria-label="group.label">
            <span class="inputTitle">{{ group.label }}{{ group.id === 'referenceImages' && referenceLimit !== undefined ? ` · ${group.references.refList.value.length}/${referenceLimit}` : '' }}</span>
            <referenceItem v-if="group.references.refList.value.length" v-model="group.references.refList.value"
              @preview="group.references.setReferencePreview" @remove="group.references.removeReference" />
            <span v-else class="inputEmpty">{{ group.id === 'referenceImages' || (isH3 && (allowReferenceOnly || hasFrame)) ? '可选' : '待连接' }}</span>
          </section>
        </div>
        <p v-if="customInput" class="inputCount">图片合计 {{ imageCount }}/{{ customInput.maxTotalImages }} 张</p>
        <p v-if="modelError || inputError" class="errorText" role="status">{{ modelError || inputError }}</p>
        <div v-if="preparation" role="status" class="generationDetails">
          <p>本次成片尺寸 {{ preparation.actualResolution.replace("x", "×") }}</p>
          <p v-if="preparation.renderResolution && preparation.renderResolution !== preparation.actualResolution">
            内部渲染 {{ preparation.renderResolution.replace("x", "×") }}（H3 网格对齐）
          </p>
          <p v-if="preparation.generateAudio !== undefined">{{ preparation.generateAudio ? '生成音轨已开启' : '生成音轨已关闭' }}</p>
          <p v-if="preparation.frames">成片 {{ preparation.frames }} 帧 · {{ preparation.duration?.toFixed(3) }} 秒（24 fps）</p>
          <p v-if="preparation.slow">慢速任务（超过 3 分钟）</p>
          <ul v-if="generationWarnings.length">
            <li v-for="warning in generationWarnings" :key="warning">{{ warning }}</li>
          </ul>
        </div>
        <promptInput v-model="data.promptModel" v-model:text="data.prompt" :references="imageReferences.referenceMentions.value"
          :materials="imageReferences.materialMentions.value" :selectMaterial="imageReferences.selectMaterialReference"
          :selectAsset="imageReferences.selectAssetReference" expandable />
        <div class="toolbar">
          <el-select :modelValue="data.model" class="model" placeholder="选择视频模型" aria-label="生成模型"
            :loading="modelsLoading" :disabled="task.generating.value" :teleported="false" @update:modelValue="selectModel">
            <el-option v-for="model in models" :key="getNodeModelKey(model)" :value="getNodeModelKey(model)" :label="model.label" />
          </el-select>
          <template v-if="isH3">
            <el-input class="timing" type="number" :modelValue="data.duration" :disabled="task.generating.value"
              placeholder="默认 124 帧" aria-label="视频时长，最多 10 秒" @update:modelValue="setTiming('duration', $event)">
              <template #suffix>秒</template>
            </el-input>
            <el-input class="timing" type="number" :modelValue="data.frames" :disabled="task.generating.value"
              placeholder="或填帧数" aria-label="视频帧数，最多 240 帧" @update:modelValue="setTiming('frames', $event)">
              <template #suffix>帧</template>
            </el-input>
          </template>
          <el-select v-else-if="options.durations.length" v-model="data.duration" class="duration" aria-label="视频时长" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="duration in options.durations" :key="duration" :value="duration" :label="`${duration} 秒`" />
          </el-select>
          <el-select v-if="isH3" :modelValue="options.resolutions.includes(data.resolution) ? data.resolution : ''"
            class="preset" :placeholder="data.resolution.trim() ? '自定义尺寸' : '约 480p'"
            aria-label="输出尺寸预设" clearable :disabled="task.generating.value" :teleported="false"
            @update:modelValue="data.resolution = $event || ''">
            <el-option v-for="resolution in options.resolutions" :key="resolution" :value="resolution" :label="presetLabel(resolution)" />
          </el-select>
          <el-input v-if="customInput" v-model="data.resolution" class="resolution" placeholder="宽×高"
            aria-label="视频分辨率（宽×高）" :disabled="task.generating.value" />
          <el-select v-else-if="options.resolutions.length" v-model="data.resolution" class="resolution" aria-label="视频分辨率" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="resolution in options.resolutions" :key="resolution" :value="resolution" :label="resolution" />
          </el-select>
          <el-select v-if="options.ratios.length" v-model="data.ratio" class="ratio" placeholder="按素材画幅"
            aria-label="视频比例" :clearable="isH3" :filterable="isH3" :allowCreate="isH3"
            :disabled="task.generating.value" :teleported="false">
            <el-option v-for="ratio in options.ratios" :key="ratio" :value="ratio" :label="ratio" />
          </el-select>
          <el-switch v-if="isDwd" v-model="generateAudio" activeText="生成音轨" aria-label="生成音轨"
            :disabled="task.generating.value || task.pendingRecovery.value" />
          <el-button type="primary" :disabled="task.cancelling.value || (!task.running.value && !task.pendingRecovery.value && (modelsLoading || !selectedModel || !!modelError || !!inputError || (!customInput && !data.prompt.trim())))"
            @click="handleGenerateClick">
            {{ task.running.value ? '停止生成' : task.pendingRecovery.value ? '复查任务' : '生成视频' }}
          </el-button>
        </div>
      </div>
    </template>
  </nodeSkeleton>
</template>

<script setup lang="ts">
import { computed, onMounted, onScopeDispose, ref, shallowRef, watch } from "vue";
import { ElButton, ElInput, ElOption, ElSelect, ElSwitch } from "element-plus";
import { IconCameraAi } from "@tabler/icons-vue";
import { findNodeModel, getNodeModelIdentity, getNodeModelKey, getTargetValues, nodeSkeleton, nodeTools, useNode, useNodeInputs, z,
  type NodeHandle, type NodeInputValue, type NodeMediaModel, type NodeVideoRequest } from "@toonflow/nodes-scaffold/runtime";
import promptInput from "@toonflow/node-shared/promptInput";
import { getPromptText } from "@toonflow/node-shared/promptText";
import referenceItem from "@toonflow/node-shared/referenceItem";
import { showNodeError } from "@toonflow/node-shared/showNodeError";
import { useNodeGeneration } from "@toonflow/node-shared/useNodeGeneration";
import { useNodeReferences } from "@toonflow/node-shared/useNodeReferences";

defineOptions({
  inheritAttrs: false,
  icon: IconCameraAi,
  handles: [
    { id: "firstFrame", type: "target", dataType: "IMAGE", label: "首帧" },
    { id: "lastFrame", type: "target", dataType: "IMAGE", label: "尾帧" },
    { id: "referenceImages", type: "target", dataType: "IMAGE", label: "参考图" },
    { id: "video", type: "source", dataType: "VIDEO", label: "视频输出" },
  ] satisfies NodeHandle[],
});
const { id, node, nodeProps, nodeEvent, outputs, files, ai } = useNode({
  label: "首尾帧＋参考图",
  onModelsChanged: () => void loadModels(true),
});
type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
const data = computed(() => node.data as {
  model: string; prompt: string; promptModel: PromptModel;
  duration?: number; frames?: number; resolution: string; ratio: string; generateAudio?: boolean; other?: Record<string, unknown>;
  mediaTask?: { providerData?: { preparation?: unknown } };
});
data.value.model ??= "";
data.value.prompt ??= "";
data.value.promptModel ??= [];
data.value.resolution ??= "";
data.value.ratio ??= "";

const firstFrame = useNodeReferences("firstFrame");
const lastFrame = useNodeReferences("lastFrame");
const imageReferences = useNodeReferences("referenceImages");
const groups = [
  { id: "firstFrame", label: "首帧", references: firstFrame },
  { id: "lastFrame", label: "尾帧", references: lastFrame },
  { id: "referenceImages", label: "参考图", references: imageReferences },
];
const { getConnectionValues } = useNodeInputs();
const durationMapSchema = z.array(z.object({
  duration: z.array(z.number().finite().positive().max(3600)).min(1),
  resolution: z.array(z.string().trim().min(1).max(64)).min(1),
  ratio: z.array(z.string().regex(/^[1-9]\d{0,3}:[1-9]\d{0,3}$/)).optional(),
})).min(1);
const frameImageInputsSchema = z.union([
  z.object({
    customResolution: z.literal(true), maxTotalImages: z.number().int().min(1).max(64),
    maxReferenceImages: z.number().int().min(0).max(64).optional(), allowReferenceOnly: z.boolean().optional(),
  }),
  z.object({ maxReferenceImages: z.number().int().min(1).max(64), durationResolutionMapWithReferences: durationMapSchema }),
]);
const providerListSchema = z.object({
  code: z.literal(200),
  data: z.array(z.object({ id: z.string(), models: z.array(z.object({ id: z.string(), frameImageInputs: z.unknown().optional() })) })),
});
const resolutionSchema = z.string().regex(/^[1-9]\d{0,8}x[1-9]\d{0,8}$/);
const aspectRatioPattern = /^[1-9]\d{0,3}:[1-9]\d{0,3}$/;
const warningSize = { from: resolutionSchema, to: resolutionSchema, reasons: z.array(z.string()).optional() };
const preparationSchema = z.object({
  frames: z.number().optional(), duration: z.number().optional(), requestedFrames: z.number().optional(),
  requestedResolution: resolutionSchema, actualResolution: resolutionSchema,
  renderResolution: resolutionSchema.optional(), renderAdjustment: z.string().optional(), generateAudio: z.boolean().optional(), slow: z.boolean().optional(),
  warnings: z.array(z.discriminatedUnion("code", [
    z.object({ code: z.literal("resolution_adjusted"), ...warningSize }),
    z.object({ code: z.enum(["image_resized", "source_below_hd", "source_over_pixels"]), ...warningSize, slot: z.string().regex(/^(?:first_png|last_png|reference_png_[0-8])$/) }),
    z.object({ code: z.literal("timing_unverified") }),
    z.object({ code: z.literal("estimated_over_budget") }),
  ])).max(13),
});
type FrameModel = NodeMediaModel & {
  durationResolutionMap: z.infer<typeof durationMapSchema>;
  frameImageInputs: z.infer<typeof frameImageInputsSchema>;
};
const models = shallowRef<FrameModel[]>([]);
const modelsLoading = ref(false);
const modelError = ref("");
const selectedModel = computed(() => findNodeModel(models.value, data.value.model));
function isH3Model(model: FrameModel | undefined) {
  return model?.providerId === "h3Omni" && (model.modelId === "h3-omni" || model.modelId === "h3-dwd");
}
function isDwdModel(model: FrameModel | undefined) {
  return model?.providerId === "h3Omni" && model.modelId === "h3-dwd";
}
const isH3 = computed(() => isH3Model(selectedModel.value));
const isDwd = computed(() => isDwdModel(selectedModel.value));
const generateAudio = computed({
  get: () => data.value.generateAudio !== false,
  set: (value: boolean) => { data.value.generateAudio = value; },
});
const visibleGroups = computed(() => isDwd.value && !imageReferences.refList.value.length
  ? groups.filter(group => group.id !== "referenceImages")
  : groups);
const hasFrame = computed(() => !!(firstFrame.refList.value.length || lastFrame.refList.value.length));
const preparation = computed(() => isH3.value
  ? preparationSchema.safeParse(data.value.mediaTask?.providerData?.preparation).data
  : undefined);
const generationWarnings = computed(() => (preparation.value?.warnings ?? []).map(warning => {
  if (warning.code === "timing_unverified") return "该组合缺少耗时实测，可能超过 600 秒";
  if (warning.code === "estimated_over_budget") return "预计耗时超过 600 秒";
  const { from, to } = warning;
  const size = to.replace("x", "×");
  if (warning.code === "resolution_adjusted") {
    const reason = warning.reasons?.includes("mp4_even_dimensions") ? "（MP4 偶数尺寸对齐）" : "";
    return `成片尺寸已从 ${from.replace("x", "×")} 调整到 ${size}${reason}`;
  }
  const { slot } = warning;
  const label = slot === "first_png" ? "首帧" : slot === "last_png" ? "尾帧" : `参考图 ${Number(slot.slice(-1)) + 1}`;
  if (warning.code === "source_over_pixels") return `${label}原图 ${size} 超过单张建议值 921,600 像素，已保留原图`;
  if (warning.code === "source_below_hd") return `${label}原图 ${size} 短边不足 720 像素，已保留原图`;
  const reasons = { image_long_edge: "素材长边", prepared_pixels: "素材总像素", conditioning_pixels: "模型编码像素", encoded_bytes: "文件大小",
    image_orientation_or_encoding: "素材编码" };
  const reason = warning.reasons?.map(key => reasons[key as keyof typeof reasons]).filter(Boolean).join("、");
  const change = from === to ? `${label}已压缩（${size}）` : `${label}已从 ${from.replace("x", "×")} 缩小到 ${size}`;
  return reason ? `${change}（${reason}）` : change;
}));
const customInput = computed(() => {
  const capability = selectedModel.value?.frameImageInputs;
  return capability && 'customResolution' in capability ? capability : undefined;
});
const allowReferenceOnly = computed(() => customInput.value?.allowReferenceOnly === true);
const referenceLimit = computed(() => selectedModel.value?.frameImageInputs.maxReferenceImages);
const imageCount = computed(() => groups.reduce((total, group) => total + group.references.refList.value.length, 0));
const lifetime = new AbortController();
let modelsReloadQueued = false;
let modelLoad: Promise<void> | undefined;
onScopeDispose(() => lifetime.abort());
onMounted(() => void loadModels());

function loadModels(refresh = false): Promise<void> {
  if (modelLoad) {
    if (refresh) modelsReloadQueued = true;
    return modelLoad;
  }
  modelLoad = readModels().finally(() => {
    modelLoad = undefined;
    if (modelsReloadQueued && !lifetime.signal.aborted) {
      modelsReloadQueued = false;
      return loadModels();
    }
    modelsLoading.value = false;
  });
  return modelLoad;
}

async function readModels() {
  modelsLoading.value = true;
  try {
    // ACT: 官方运行目录只返回标准字段，供应商目录保留适配器的声明。
    const [catalog, response] = await Promise.all([
      ai.getMediaModels(lifetime.signal),
      fetch("/api/providers/media/list", { cache: "no-store", signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(15000)]) }),
    ]);
    if (!response.ok) throw new Error("读取媒体供应商失败");
    const { data: providers } = providerListSchema.parse(await response.json());
    if (lifetime.signal.aborted || modelsReloadQueued) return;
    models.value = catalog.flatMap(model => {
      if (model.type !== "video" || !model.mode?.includes("startEndRequired")) return [];
      const providerModel = providers.find(provider => provider.id === model.providerId)?.models.find(item => item.id === model.modelId);
      const capability = frameImageInputsSchema.safeParse(providerModel?.frameImageInputs);
      const baseMappings = durationMapSchema.safeParse(model.durationResolutionMap);
      return capability.success && baseMappings.success
        ? [{ ...model, frameImageInputs: capability.data, durationResolutionMap: baseMappings.data }] : [];
    });
    if (!data.value.model && models.value[0]) data.value.model = getNodeModelKey(models.value[0]);
    modelError.value = models.value.length ? "" : "请先安装支持首尾帧与参考图的视频供应商";
  } catch {
    if (!lifetime.signal.aborted && !modelsReloadQueued) modelError.value = "无法读取视频模型，请重新打开画布";
  }
}

function limit(port: string) {
  if (port !== "referenceImages") return 1;
  return selectedModel.value ? referenceLimit.value : 0;
}
nodeEvent.on("canConnect", (connection, context) => {
  const group = groups.find(item => item.id === connection.targetHandle);
  if (!group) return false;
  const connected = getConnectionValues(group.id, connection, context).length;
  const maximum = limit(group.id);
  if (maximum !== undefined && connected > maximum) return false;
  if (!customInput.value) return true;
  const total = groups.reduce((count, item) => count + (item === group ? connected
    : getTargetValues(id, item.id, context.nodes, context.edges).length), 0);
  return total <= customInput.value.maxTotalImages;
});
const inputError = computed(() => {
  if (!selectedModel.value) return data.value.model && !modelsLoading.value ? "当前视频模型不可用，请重新选择" : "";
  const { duration, frames } = data.value;
  if (isH3.value && duration !== undefined && !(duration > 0 && duration <= 10)) return "请输入大于 0 且不超过 10 的秒数";
  if (isH3.value && frames !== undefined && (!Number.isInteger(frames) || frames < 1 || frames > 240)) return "请输入 1 至 240 的整数帧数";
  if (isDwd.value && imageReferences.refList.value.length) return "H3 DWD 只接收首帧或尾帧，请先移除独立参考图连线";
  if (isH3.value && !(allowReferenceOnly.value ? imageCount.value : hasFrame.value)) {
    return allowReferenceOnly.value ? "请至少连接一张图片到首帧、尾帧或参考图" : "请至少连接首帧或尾帧";
  }
  if (customInput.value && imageCount.value > customInput.value.maxTotalImages) {
    return `首帧、尾帧和参考图合计最多 ${customInput.value.maxTotalImages} 张，请移除多余素材`;
  }
  for (const group of groups) {
    const items = group.references.refList.value;
    const maximum = limit(group.id);
    if (!customInput.value && !items.length && group.id !== "referenceImages") return `请连接${group.label}图片`;
    if (maximum !== undefined && items.length > maximum) return `${group.label}最多可连接 ${maximum} 张图片`;
    if (items.some(item => !imageInput(item))) return `${group.label}有节点尚未载入图片`;
  }
  return "";
});
function modelMappings(model?: FrameModel) {
  const capability = model?.frameImageInputs;
  if (imageReferences.refList.value.length && capability && 'durationResolutionMapWithReferences' in capability) {
    return capability.durationResolutionMapWithReferences;
  }
  return model?.durationResolutionMap ?? [];
}
function setTiming(field: "duration" | "frames", value: string) {
  const amount = value === "" ? undefined : Number(value);
  data.value.duration = field === "duration" ? amount : undefined;
  data.value.frames = field === "frames" ? amount : undefined;
}

function selectModel(key: string) {
  if (key !== data.value.model && isH3Model(findNodeModel(models.value, key))) {
    Object.assign(data.value, { resolution: "", ratio: "" });
  }
  if (isH3.value !== isH3Model(findNodeModel(models.value, key))) setTiming("duration", "");
  data.value.model = key;
}

function modelOptions(model: FrameModel | undefined, duration: number | undefined, resolution: string, ratio: string) {
  const rows = modelMappings(model);
  const durations = [...new Set(rows.flatMap(row => row.duration))].sort((a, b) => a - b);
  const h3 = isH3Model(model);
  if (!h3 && (duration === undefined || !durations.includes(duration))) duration = durations[0];
  const matching = h3 ? rows : rows.filter(row => duration !== undefined && row.duration.includes(duration));
  const resolutions = [...new Set(matching.flatMap(row => row.resolution))];
  const custom = model && "customResolution" in model.frameImageInputs;
  if (!custom && !resolutions.includes(resolution)) resolution = resolutions[0] ?? "";
  const ratios = [...new Set(matching.filter(row => custom ? h3 && !resolution.trim() : row.resolution.includes(resolution))
    .flatMap(row => row.ratio ?? []))];
  if (h3 && !resolution.trim() && aspectRatioPattern.test(ratio) && !ratios.includes(ratio)) {
    ratios.push(ratio);
  }
  if (!ratios.includes(ratio)) ratio = custom ? "" : (ratios[0] ?? "");
  return { duration, resolution, ratio, durations, resolutions, ratios };
}
const options = computed(() => modelOptions(selectedModel.value, data.value.duration, data.value.resolution, data.value.ratio));
function presetLabel(resolution: string) {
  const [width, height] = resolution.split("x").map(Number);
  if (!width || !height) return resolution;
  const shape = width === height ? "方形" : width > height ? "横屏" : "竖屏";
  return `${shape} ${width}×${height}`;
}
watch(options, ({ duration, resolution, ratio }) => {
  if (selectedModel.value) Object.assign(data.value, { duration, resolution, ratio });
}, { immediate: true });

function imageInput(item?: NodeInputValue) {
  return item?.dataType === "IMAGE" && item.value ? { path: item.value.url, mimeType: item.value.mimeType } : undefined;
}
const outputVideo = computed(() => outputs.value.video?.dataType === "VIDEO" ? outputs.value.video.value : undefined);
const videoUrl = files.useFileUrl(outputVideo, error => showNodeError(error, "读取生成视频失败"));
const mediaAspect = ref(16 / 9);
function updateMediaAspect(event: Event) {
  const video = event.currentTarget as HTMLVideoElement;
  if (video.videoWidth && video.videoHeight) mediaAspect.value = video.videoWidth / video.videoHeight;
}

let generation: AbortController | undefined;
const task = useNodeGeneration(outputs, () => generation?.abort(), { ai, models });
function readPrompt() {
  const mentions = new Map(imageReferences.referenceMentions.value.map(item => [item.id, item.value]));
  let missing = false;
  const prompt = data.value.promptModel?.length ? getPromptText(data.value.promptModel, id => {
    const value = mentions.get(id);
    if (!value) missing = true;
    return value ?? "";
  }) : data.value.prompt;
  return { prompt, missing };
}
function getConfig() {
  const model = selectedModel.value;
  const text = readPrompt();
  const { durations, resolutions, ratios } = options.value;
  const inputs = Object.fromEntries(groups.map(({ id, references }) => [id, references.refList.value.map(item => ({
    source: item.source, sourceHandle: item.sourceHandle, ready: !!imageInput(item),
  }))]));
  return {
    config: { ...(model && getNodeModelIdentity(model)), duration: data.value.duration, ...(isH3.value ? { frames: data.value.frames } : {}), resolution: data.value.resolution,
      ratio: data.value.ratio, ...(isDwd.value ? { generateAudio: generateAudio.value } : {}) },
    models: models.value.map(item => ({ ...getNodeModelIdentity(item), label: item.label, durationResolutionMap: item.durationResolutionMap, frameImageInputs: item.frameImageInputs })),
    durations, resolutions, ratios, inputs, prompt: text.prompt,
    ...(preparation.value ? { preparation: preparation.value } : {}),
    error: modelError.value || inputError.value || (text.missing ? "提示词中的参考图已移除，请重新选择" : ""),
  };
}
function editable() {
  if (task.generating.value || task.pendingRecovery.value || task.cancelling.value) throw new Error("请等待当前视频任务结束");
}
nodeTools.register({
  name: "getConfig", description: "读取当前模型、音轨开关、可选规格、提示词、素材顺序及最近任务的尺寸、素材和耗时提示。customResolution 模型可直接填写宽×高。",
  parameters: z.strictObject({}),
  async execute(_args, { signal }) {
    await loadModels();
    signal?.throwIfAborted();
    return getConfig();
  },
});
nodeTools.register({
  name: "setConfig",
  description: "设置模型和视频规格。H3 可传 duration 秒或 frames 帧，二选一，最多请求 10 秒或 240 帧。向上对齐至 5 + 17k 帧。传 duration: null 恢复默认 124 帧。providerId、modelId 成对传入。Omni 和 DWD 默认按目标画幅生成约 480p 视频。支持自定义宽高，成片每帧最多 921,600 像素。传空 resolution 恢复默认尺寸。DWD 的 generateAudio 默认开启，设为 false 可生成静音片。",
  parameters: z.strictObject({ providerId: z.string().min(1).optional(), modelId: z.string().min(1).optional(),
    duration: z.number().positive().nullable().optional().describe("H3 最多 10 秒，null 恢复默认 124 帧"),
    frames: z.number().int().positive().max(240).optional().describe("H3 请求帧数，和 duration 二选一"),
    generateAudio: z.boolean().optional().describe("仅 H3 DWD 支持。默认为 true，false 生成无音轨 MP4"),
    resolution: z.string().optional().describe("显式成片宽×高，空字符串恢复约 480p"),
    ratio: z.string().optional().describe("省略成片分辨率时的目标画幅，如 9:16；空字符串按素材画幅"),
  }).refine(args => (args.providerId === undefined) === (args.modelId === undefined), "providerId 与 modelId 必须同时提供"),
  async execute(args, { signal }) {
    await loadModels();
    signal?.throwIfAborted();
    editable();
    const model = args.modelId === undefined ? selectedModel.value : findNodeModel(models.value, { providerId: args.providerId!, modelId: args.modelId });
    if (!model || modelError.value) throw new Error(modelError.value || "请选择 getConfig 返回的有效模型");
    const customResolution = "customResolution" in model.frameImageInputs;
    const dwd = isDwdModel(model);
    if (args.generateAudio !== undefined && !dwd) throw new Error("音轨开关仅适用于 H3 DWD");
    if (isH3Model(model) && args.ratio && !aspectRatioPattern.test(args.ratio)) {
      throw new Error("画幅格式应为两个正整数，例如 9:16");
    }
    const resetSize = model !== selectedModel.value && isH3Model(model);
    const size = args.resolution ?? (resetSize ? "" : data.value.resolution);
    const h3 = isH3Model(model);
    if (args.frames !== undefined && (!h3 || args.duration !== undefined)) throw new Error("帧数仅适用于 H3，并与时长二选一");
    if (h3 && args.duration && args.duration > 10) throw new Error("H3 最多请求 10 秒");
    const resetTiming = h3 !== isH3.value || args.frames !== undefined || args.duration !== undefined;
    const seconds = resetTiming ? args.duration ?? undefined : data.value.duration;
    const frames = resetTiming ? args.frames : data.value.frames;
    const next = modelOptions(model, seconds, size, args.ratio ?? (resetSize ? "" : data.value.ratio));
    if (!h3 && args.duration !== undefined && (args.duration === null || !next.durations.includes(args.duration))) throw new Error("模型不支持该时长，请查看 getConfig");
    if (!customResolution && args.resolution !== undefined && !next.resolutions.includes(args.resolution)) throw new Error("当前档位不支持该分辨率");
    if (!customResolution && args.ratio !== undefined && !next.ratios.includes(args.ratio)) throw new Error("当前档位不支持该比例");
    const { duration, resolution, ratio } = next;
    Object.assign(data.value, { model: getNodeModelKey(model), duration, frames, resolution, ratio });
    if (args.generateAudio !== undefined) generateAudio.value = args.generateAudio;
    if (args.resolution !== undefined && Object.keys(args).length === 1) return { resolution };
    return { ...getNodeModelIdentity(model), duration, frames, resolution, ratio, ...(dwd ? { generateAudio: generateAudio.value } : {}) };
  },
});
nodeTools.register({
  name: "setPrompt", description: "设置多行提示词。{{ref 1}} 对应 referenceImages 列表的第一张参考图。",
  parameters: z.strictObject({ prompt: z.string() }),
  execute({ prompt }) {
    editable();
    data.value.promptModel = prompt.split("\n").map(text => [{ type: "Write", text }]);
    data.value.prompt = prompt;
    return { prompt };
  },
});
nodeTools.register({
  name: "setReferenceOrder", description: "对 referenceImages 的现有连线排序，按 getConfig 返回的 source、sourceHandle 提交完整列表。",
  parameters: z.strictObject({ order: z.array(z.strictObject({ source: z.string().min(1), sourceHandle: z.string().min(1) })) }),
  execute({ order }) {
    editable();
    const items = imageReferences.refList.value;
    const sorted = order.map(key => items.find(item => item.source === key.source && item.sourceHandle === key.sourceHandle));
    if (sorted.length !== items.length || new Set(sorted).size !== items.length || sorted.some(item => !item)) throw new Error("排序必须包含全部已连接的参考图，每个端口一次");
    imageReferences.refList.value = sorted.filter(item => item !== undefined);
    return { order };
  },
});
nodeTools.register({
  name: "generateVideo", description: "使用已连接的原始素材启动视频生成，已有未决任务时续查。H3 未指定尺寸时默认约 480p，单图像素和 600 秒耗时仅作提示，保留原始素材。用 getGenerationStatus 查询状态和成片，用 getConfig 的 preparation 查看实际尺寸和调整原因。",
  parameters: z.strictObject({}),
  execute(_args, { signal }) {
    signal?.throwIfAborted();
    return startGeneration();
  },
});
async function handleGenerateClick() {
  try {
    if (task.running.value) { await task.cancel(); return; }
    startGeneration();
  } catch (error) {
    if (!lifetime.signal.aborted) showNodeError(error, "视频生成失败");
  }
}

function startGeneration() {
  if (task.cancelling.value) throw new Error("任务正在取消");
  if (task.generating.value) return { status: "running" };
  const reportFailure = (error: unknown) => { if (!lifetime.signal.aborted) showNodeError(error, "视频生成失败"); };
  if (task.pendingRecovery.value) {
    void task.resume().catch(reportFailure);
    return { status: "running" };
  }
  const model = selectedModel.value;
  const first = imageInput(firstFrame.refList.value[0]);
  const last = imageInput(lastFrame.refList.value[0]);
  if (modelsLoading.value || modelError.value || !model || inputError.value || (!customInput.value && (!first || !last))) {
    throw new Error(modelError.value || inputError.value || "请等模型加载完成并检查输入");
  }
  const text = readPrompt();
  if (text.missing) throw new Error("提示词中的参考图已移除，请重新选择");
  const prompt = text.prompt.trim();
  if (!prompt && !customInput.value) throw new Error("请输入生成提示词");
  const images = imageReferences.refList.value.map(imageInput).filter(item => item !== undefined);
  const request: Omit<NodeVideoRequest, "directory"> = {
    ...getNodeModelIdentity(model), mode: "startEndRequired", prompt,
    firstFrame: first, lastFrame: last, images: images.length ? images : undefined,
    duration: data.value.duration, resolution: data.value.resolution.trim() ? data.value.resolution : undefined,
    ratio: customInput.value && data.value.resolution.trim() ? undefined : (data.value.ratio || undefined),
    ...(isDwdModel(model) ? { generateAudio: generateAudio.value } : {}),
    other: isH3.value ? { ...data.value.other, frames: data.value.frames } : data.value.other, outputDirectory: `assets/${id}`,
  };
  const controller = generation = new AbortController();
  void task.run(async directory => {
    const signal = AbortSignal.any([controller.signal, lifetime.signal]);
    const [result] = await task.generate("video", { ...request, directory }, signal);
    signal.throwIfAborted();
    if (!result) throw new Error("供应商未返回视频");
    outputs.value.video = { dataType: "VIDEO", value: { url: result.path, mimeType: result.mimeType } };
  }).catch(reportFailure).finally(() => {
    if (generation === controller) generation = undefined;
  });
  return { status: "running" };
}
</script>

<style scoped>
.preview {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 8px;
  width: 100%;
  height: 100%;
  min-height: 132px;
}
.video { display: block; width: 100%; height: 100%; object-fit: contain; }
.inputLabels {
  display: flex;
  align-items: flex-start;
  flex-direction: column;
  justify-content: space-evenly;
  pointer-events: none;
}
.inputLabels span {
  background: var(--el-bg-color);
  border: 1px solid var(--el-border-color-light);
  border-radius: 4px;
  padding: 2px 6px;
  font-size: 12px;
}
.settings { display: grid; gap: 8px; padding: 12px; background: var(--el-bg-color); border-radius: 8px; }
.inputs { display: grid; grid-template-columns: 104px 104px minmax(0, 1fr); gap: 8px; }
.inputGroup { display: flex; flex-direction: column; gap: 4px; min-width: 0; min-height: 72px; padding: 5px 8px; border: 1px solid var(--el-border-color-light); border-radius: 5px; font-size: 12px; }
.inputTitle { font-weight: 600; }
.inputEmpty { color: var(--el-text-color-secondary); }
.inputCount { margin: 0; color: var(--el-text-color-secondary); font-size: 12px; }
.errorText { margin: 0; color: var(--el-color-danger); font-size: 12px; }
.generationDetails {
  font-size: 12px;
  p { margin: 0; color: var(--el-text-color-secondary); }
  ul { margin: 4px 0 0; padding-inline-start: 18px; color: var(--el-color-warning-dark-2); }
}
.timing { width: 126px; }
.toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.model { flex: 1; min-width: 120px; }
.duration { width: 82px; }
.preset { width: 156px; }
.resolution { width: 111px; }
.ratio { width: 82px; }
</style>
