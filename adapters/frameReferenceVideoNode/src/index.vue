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
        <span v-for="group in groups" :key="group.id">{{ group.label }}</span>
      </div>
      <video v-if="videoUrl" :key="videoUrl" :src="videoUrl" class="video nodrag nopan" controls playsinline preload="metadata"
        aria-label="生成视频预览" @loadedmetadata="updateMediaAspect" />
    </div>
    <template #bottom>
      <div class="settings nodrag nopan">
        <div class="inputs">
          <section v-for="group in groups" :key="group.id" class="inputGroup" :aria-label="group.label">
            <span class="inputTitle">{{ group.label }}{{ group.id === 'referenceImages' && referenceLimit !== undefined ? ` · ${group.references.refList.value.length}/${referenceLimit}` : '' }}</span>
            <referenceItem v-if="group.references.refList.value.length" v-model="group.references.refList.value"
              @preview="group.references.setReferencePreview" @remove="group.references.removeReference" />
            <span v-else class="inputEmpty">{{ group.id === 'referenceImages' ? '可选' : '待连接' }}</span>
          </section>
        </div>
        <p v-if="customInput" class="inputCount">图片合计 {{ imageCount }}/{{ customInput.maxTotalImages }} 张</p>
        <p v-if="modelError || inputError" class="errorText" role="status">{{ modelError || inputError }}</p>
        <promptInput v-model="data.promptModel" v-model:text="data.prompt" :references="imageReferences.referenceMentions.value"
          :materials="imageReferences.materialMentions.value" :selectMaterial="imageReferences.selectMaterialReference"
          :selectAsset="imageReferences.selectAssetReference" expandable />
        <div class="toolbar">
          <el-select v-model="data.model" class="model" placeholder="选择视频模型" aria-label="生成模型"
            :loading="modelsLoading" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="model in models" :key="getNodeModelKey(model)" :value="getNodeModelKey(model)" :label="model.label" />
          </el-select>
          <el-select v-if="durations.length" v-model="data.duration" class="duration" aria-label="视频时长" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="duration in durations" :key="duration" :value="duration" :label="`${duration} 秒`" />
          </el-select>
          <el-input v-if="customInput" v-model="data.resolution" class="resolution" placeholder="宽×高"
            aria-label="视频分辨率（宽×高）" :disabled="task.generating.value" />
          <el-select v-else-if="resolutions.length" v-model="data.resolution" class="resolution" aria-label="视频分辨率" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="resolution in resolutions" :key="resolution" :value="resolution" :label="resolution" />
          </el-select>
          <el-select v-if="!customInput && ratios.length" v-model="data.ratio" class="ratio" aria-label="视频比例" :disabled="task.generating.value" :teleported="false">
            <el-option v-for="ratio in ratios" :key="ratio" :value="ratio" :label="ratio" />
          </el-select>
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
import { ElButton, ElInput, ElOption, ElSelect } from "element-plus";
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
  onModelsChanged: () => void loadModels(),
});
type PromptModel = NonNullable<InstanceType<typeof promptInput>["$props"]["modelValue"]>;
const data = computed(() => node.data as {
  model: string; prompt: string; promptModel: PromptModel;
  duration?: number; resolution: string; ratio: string; other?: Record<string, unknown>;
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
  z.object({ customResolution: z.literal(true), maxTotalImages: z.number().int().min(1).max(64) }),
  z.object({ maxReferenceImages: z.number().int().min(1).max(64), durationResolutionMapWithReferences: durationMapSchema }),
]);
const providerListSchema = z.object({
  code: z.literal(200),
  data: z.array(z.object({ id: z.string(), models: z.array(z.object({ id: z.string(), frameImageInputs: z.unknown().optional() })) })),
});
type FrameModel = NodeMediaModel & {
  durationResolutionMap: z.infer<typeof durationMapSchema>;
  frameImageInputs: z.infer<typeof frameImageInputsSchema>;
};
const models = shallowRef<FrameModel[]>([]);
const modelsLoading = ref(false);
const modelError = ref("");
const selectedModel = computed(() => findNodeModel(models.value, data.value.model));
const customInput = computed(() => {
  const capability = selectedModel.value?.frameImageInputs;
  return capability && 'customResolution' in capability ? capability : undefined;
});
const referenceLimit = computed(() => {
  const capability = selectedModel.value?.frameImageInputs;
  return capability && 'maxReferenceImages' in capability ? capability.maxReferenceImages : undefined;
});
const imageCount = computed(() => groups.reduce((total, group) => total + group.references.refList.value.length, 0));
const lifetime = new AbortController();
let modelsReloadQueued = false;
onScopeDispose(() => lifetime.abort());
onMounted(() => void loadModels());

async function loadModels() {
  if (lifetime.signal.aborted) return;
  if (modelsLoading.value) {
    modelsReloadQueued = true;
    return;
  }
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
  } finally {
    modelsLoading.value = false;
    if (modelsReloadQueued) {
      modelsReloadQueued = false;
      void loadModels();
    }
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
const mappings = computed(() => {
  const model = selectedModel.value;
  const capability = model?.frameImageInputs;
  if (imageReferences.refList.value.length && capability && 'durationResolutionMapWithReferences' in capability) {
    return capability.durationResolutionMapWithReferences;
  }
  return model?.durationResolutionMap ?? [];
});
const durations = computed(() => [...new Set(mappings.value.flatMap(item => item.duration))].sort((a, b) => a - b));
const resolutions = computed(() => [...new Set(mappings.value.filter(row => data.value.duration !== undefined && row.duration.includes(data.value.duration)).flatMap(row => row.resolution))]);
const ratios = computed(() => [...new Set(mappings.value.filter(row => row.resolution.includes(data.value.resolution)
  && data.value.duration !== undefined && row.duration.includes(data.value.duration)).flatMap(row => row.ratio ?? []))]);
watch([selectedModel, mappings, () => data.value.duration, () => data.value.resolution, () => data.value.ratio], () => {
  if (!selectedModel.value) return;
  if (data.value.duration === undefined || !durations.value.includes(data.value.duration)) data.value.duration = durations.value[0];
  if (customInput.value) return;
  if (!resolutions.value.includes(data.value.resolution)) data.value.resolution = resolutions.value[0] ?? "";
  if (!ratios.value.includes(data.value.ratio)) data.value.ratio = ratios.value[0] ?? "";
});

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
nodeTools.register({
  name: "setConfig",
  description: "设置此节点的自定义视频分辨率（宽×高）。空字符串恢复默认值。",
  parameters: z.strictObject({ resolution: z.string() }),
  execute({ resolution }) {
    if (!customInput.value) throw new Error("当前模型未启用自定义分辨率");
    if (task.generating.value) throw new Error("请等待当前视频生成结束");
    data.value.resolution = resolution;
    return { resolution };
  },
});
async function handleGenerateClick() {
  try {
    if (task.running.value) { await task.cancel(); return; }
    if (task.pendingRecovery.value) { await task.resume(); return; }
    await startGeneration();
  } catch (error) {
    if (!lifetime.signal.aborted) showNodeError(error, "视频生成失败");
  }
}

async function startGeneration() {
  const model = selectedModel.value;
  const first = imageInput(firstFrame.refList.value[0]);
  const last = imageInput(lastFrame.refList.value[0]);
  if (!model || inputError.value || (!customInput.value && (!first || !last))) {
    throw new Error(inputError.value || "请先连接首尾帧并选择模型");
  }
  const mentions = new Map(imageReferences.referenceMentions.value.map(item => [item.id, item.value]));
  let invalidReference = false;
  const prompt = (data.value.promptModel?.length ? getPromptText(data.value.promptModel, referenceId => {
    const value = mentions.get(referenceId);
    if (!value) invalidReference = true;
    return value ?? "";
  }) : data.value.prompt).trim();
  if (invalidReference) throw new Error("提示词中的参考图已移除，请重新选择");
  if (!prompt && !customInput.value) throw new Error("请输入生成提示词");
  const images = imageReferences.refList.value.map(imageInput).filter(item => item !== undefined);
  const request: Omit<NodeVideoRequest, "directory"> = {
    ...getNodeModelIdentity(model), mode: "startEndRequired", prompt,
    firstFrame: first, lastFrame: last, images: images.length ? images : undefined,
    duration: data.value.duration, resolution: data.value.resolution.trim() ? data.value.resolution : undefined,
    ratio: customInput.value ? undefined : (data.value.ratio || undefined),
    other: data.value.other, outputDirectory: `assets/${id}`,
  };
  const controller = generation = new AbortController();
  try {
    await task.run(async directory => {
      const signal = AbortSignal.any([controller.signal, lifetime.signal]);
      const [result] = await task.generate("video", { ...request, directory }, signal);
      signal.throwIfAborted();
      if (!result) throw new Error("供应商未返回视频");
      outputs.value.video = { dataType: "VIDEO", value: { url: result.path, mimeType: result.mimeType } };
    });
  } finally {
    if (generation === controller) generation = undefined;
  }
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
.toolbar { display: flex; gap: 6px; align-items: center; }
.model { flex: 1; min-width: 120px; }
.duration { width: 82px; }
.resolution { width: 111px; }
.ratio { width: 82px; }
</style>
