type OmniInput = { type: "base64"; data: string; mimeType: string } | { type: "binary"; data: Uint8Array; mimeType: string };
type OmniRequest = {
  model: string;
  prompt: string;
  images?: OmniInput[];
  firstFrame?: OmniInput;
  lastFrame?: OmniInput;
  videos?: OmniInput[];
  audios?: OmniInput[];
  other?: { retakeMode?: unknown; requestKey?: unknown };
  duration?: number;
  generateAudio?: boolean;
  resolution?: string;
  ratio?: string;
};
type Warning = { code: "resolution_adjusted" | "image_resized"; from: string; to: string; slot?: string; reasons?: string[] };
type Preparation = { requestedResolution: string; actualResolution: string; renderResolution?: string;
  renderAdjustment?: string; generateAudio?: boolean; slow?: boolean; warnings: Warning[] };
type Recovery = {
  baseUrl: string; requestKey: string; taskId?: string; retake?: boolean; stage?: string;
  retryInput?: ReturnType<typeof retakeJob>["input"]; preparation?: Preparation;
};
type Context = {
  config: { baseUrl: string; apiKey: string };
  signal?: AbortSignal;
  saveTaskData?: (data: Recovery) => Promise<void>;
  tool: { fetch: typeof fetch };
};
type Job = {
  task_id: string;
  state: "queued" | "dispatching" | "submitted" | "running" | "collecting" | "completed" | "failed" | "cancelled" | "unknown";
  error_code?: string;
  environment_error?: { code?: string };
  result?: { bytes: number; sha256: string };
  requested_resolution?: string;
  actual_resolution?: string;
  render_resolution?: string;
  render_adjustment?: string;
  generate_audio?: boolean;
  slow?: boolean;
  warnings?: Warning[];
};

const modelId = "h3-omni";
const dwdModelId = "h3-dwd";
const retakeModelId = "h3-omni-retake";
const taskIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const resolutionPattern = /^[1-9]\d{0,8}x[1-9]\d{0,8}$/;
const imageSlotPattern = /^(?:first_png|last_png|reference_png_[0-8])$/;
const capabilitiesPath = "/api/v1/h3-omni/capabilities";
const maxVideoBytes = 100 * 1024 * 1024;

function bridgeUrl(value: string) {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("请填写不含凭据或查询参数的 ComfyBridge HTTP 地址");
  }
  return url.href.replace(/\/+$/, "");
}

function mediaBase64(image: OmniInput | undefined) {
  if (!image) return undefined;
  if (image.type === "base64") return image.data.replace(/^data:[^,]*;base64,/i, "");
  if (image.type === "binary") return Buffer.from(image.data).toString("base64");
  failGeneration("H3 Omni 无法读取参考素材的文件字节");
}

function failGeneration(message: string): never {
  throw Object.assign(new Error(message), { code: "MEDIA_TASK_FAILED" });
}

async function call(context: Context, baseUrl: string, path: string, init?: RequestInit) {
  const apiKey = context.config.apiKey.trim();
  if (!apiKey) throw new Error("请在 H3 Omni 供应商设置中填写 Bridge 密钥");
  const response = await context.tool.fetch(baseUrl + path, {
    ...init,
    headers: { Authorization: "Bearer " + apiKey, ...init?.headers },
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(path.endsWith("/result") ? 120_000 : 30_000), ...(context.signal ? [context.signal] : [])]),
  });
  if (response.ok || (path === capabilitiesPath && response.status === 404)) return response;
  const error = await response.json().catch(() => null) as { error?: { code?: string; message?: string; details?: { available_resolutions?: string[] } } } | null;
  const code = error?.error?.code;
  if (response.status === 401) throw new Error("ComfyBridge 拒绝了供应商凭据");
  if (init?.method === "POST" && code === "external_gpu_busy") failGeneration("GPU 正由其他任务使用，Bridge 尚未受理本次请求");
  if (init?.method === "POST" && code === "backend_unavailable") failGeneration("Bridge 当前无法受理新任务，请稍后再生成");
  if (code === "queue_full") failGeneration("ComfyBridge 队列已满，请稍后再提交");
  if (code === "unknown_workflow" || (response.status === 404 && path === "/api/v1/jobs" && init?.method === "POST")) {
    failGeneration("ComfyBridge 尚未启用所选 H3 工作流，请检查 Bridge 版本和模型能力");
  }
  if (code === "resolution_unavailable") {
    const sizes = error?.error?.details?.available_resolutions;
    const available = Array.isArray(sizes) ? sizes.filter(size => resolutionPattern.test(size)) : [];
    failGeneration(available.length ? "H3 DWD 当前可用尺寸为 " + available.join("、") : (error?.error?.message ?? "H3 DWD 未启用所请求的尺寸"));
  }
  if (code === "invalid_request" || code === "request_conflict" || code === "request_too_large") {
    const message = error?.error?.message;
    failGeneration(typeof message === "string" && message ? message : "ComfyBridge 拒绝本次输入（" + code + "）");
  }
  throw new Error("ComfyBridge 请求未完成（HTTP " + response.status + "）");
}

function wait(signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    signal?.throwIfAborted();
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", cancel);
      resolve();
    }, 2000);
    function cancel() {
      clearTimeout(timer);
      reject(signal?.reason);
    }
    signal?.addEventListener("abort", cancel, { once: true });
  });
}

async function download(context: Context, baseUrl: string, job: Job) {
  const result = job.result;
  if (!result || !Number.isSafeInteger(result.bytes) || result.bytes <= 0 || result.bytes > maxVideoBytes
      || !/^[0-9a-f]{64}$/.test(result.sha256)) {
    failGeneration("ComfyBridge 的 MP4 结果无效或超过 Toonflow 的 100 MiB 上限");
  }
  const response = await call(context, baseUrl, "/api/v1/jobs/" + job.task_id + "/result");
  const reader = response.body?.getReader();
  if (!reader) throw new Error("ComfyBridge 没有返回视频内容");
  const data = new Uint8Array(result.bytes);
  let received = 0;
  try {
    if (response.headers.get("content-type")?.split(";")[0] !== "video/mp4"
        || response.headers.get("x-content-sha256") !== result.sha256) {
      throw new Error("ComfyBridge 视频响应与结果回执不符");
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (received + value.byteLength > data.byteLength) throw new Error("ComfyBridge 视频超过回执大小");
      data.set(value, received);
      received += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (received !== data.byteLength || Buffer.from(data.subarray(4, 8)).toString("ascii") !== "ftyp") {
    throw new Error("ComfyBridge 的 MP4 下载不完整");
  }
  return [{ mediaType: "video" as const, type: "binary" as const, mimeType: "video/mp4", data }];
}

async function submit(context: Context, recovery: Recovery, workflow: string, input: object) {
  const response = await call(context, recovery.baseUrl, "/api/v1/jobs", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": recovery.requestKey },
    body: new Blob([JSON.stringify({ workflow, input }, (key, value: unknown) =>
      recovery.retake && typeof value === "string" && (key === "first_frame" || key === "last_frame" || /^\d+$/.test(key))
        ? value.replace(/^data:(?:image\/png|video\/mp4|audio\/wav);base64,/, "") : value)]),
  });
  const job = await response.json() as Job;
  if (typeof job?.task_id !== "string" || !taskIdPattern.test(job.task_id)) throw new Error("ComfyBridge 返回的任务 ID 无效，可按原请求键核对");
  return job;
}

function readPreparation(job: Job): Preparation | undefined {
  const { requested_resolution: requestedResolution, actual_resolution: actualResolution } = job;
  if (typeof requestedResolution !== "string" || !resolutionPattern.test(requestedResolution)
      || typeof actualResolution !== "string" || !resolutionPattern.test(actualResolution)) return;
  const warnings: Warning[] = [];
  for (const entry of Array.isArray(job.warnings) ? job.warnings.slice(0, 12) : []) {
    if (!entry || typeof entry.from !== "string" || typeof entry.to !== "string"
        || !resolutionPattern.test(entry.from) || !resolutionPattern.test(entry.to)) continue;
    const { code, from, to, slot } = entry;
    const reasons = Array.isArray(entry.reasons) ? entry.reasons.filter(reason => typeof reason === "string") : undefined;
    const details = reasons?.length ? { reasons } : {};
    if (code === "resolution_adjusted") warnings.push({ code, from, to, ...details });
    if (code === "image_resized" && typeof slot === "string" && imageSlotPattern.test(slot)) {
      warnings.push({ code, from, to, slot, ...details });
    }
  }
  const renderResolution = job.render_resolution && resolutionPattern.test(job.render_resolution) ? job.render_resolution : undefined;
  return {
    requestedResolution, actualResolution, slow: job.slow === true, warnings,
    ...(renderResolution ? { renderResolution } : {}),
    ...(typeof job.render_adjustment === "string" ? { renderAdjustment: job.render_adjustment } : {}),
    ...(typeof job.generate_audio === "boolean" ? { generateAudio: job.generate_audio } : {}),
  };
}

async function retrieve(context: Context, recovery: Recovery) {
  const baseUrl = bridgeUrl(context.config.baseUrl);
  if (baseUrl !== recovery.baseUrl) throw new Error("请切回原 ComfyBridge 地址后恢复任务");
  let taskId = recovery.taskId;
  if (!taskId) {
    const query = new URLSearchParams({ request_key: recovery.requestKey });
    const response = await call(context, baseUrl, "/api/v1/jobs?" + query);
    taskId = (await response.json() as { items: Job[] }).items[0]?.task_id;
    if (!taskId && recovery.retake && recovery.retryInput) {
      taskId = (await submit(context, recovery, "h3-omni-retake-v1", recovery.retryInput)).task_id;
    }
    if (taskId && taskIdPattern.test(taskId)) {
      const { retryInput, ...checkpoint } = recovery;
      recovery = { ...checkpoint, taskId };
      await context.saveTaskData?.(recovery);
    }
  }
  if (!taskId || !taskIdPattern.test(taskId)) throw new Error("暂未查到原任务，请按原请求核对 Bridge 队列");
  let stage = recovery.stage;
  let rendering = false;
  let deadline = Date.now() + 25 * 60 * 1000;
  while (Date.now() < deadline) {
    const response = await call(context, baseUrl, "/api/v1/jobs/" + taskId);
    const job = await response.json() as Job;
    if (job.task_id !== taskId) throw new Error("ComfyBridge 回执与原任务不符");
    if (!recovery.retake) {
      const preparation = readPreparation(job);
      if (preparation && (!recovery.preparation || preparation.slow !== recovery.preparation.slow)) {
        recovery = { ...recovery, taskId, preparation };
        await context.saveTaskData?.(recovery);
      }
    }
    if (recovery.retake) {
      const next = job.environment_error?.code ?? job.error_code ?? job.state;
      if (job.state === "running" && !rendering) {
        rendering = true;
        deadline = Date.now() + 25 * 60 * 1000;
      }
      if (next !== stage || taskId !== recovery.taskId) {
        stage = next;
        recovery = { ...recovery, taskId, stage };
        await context.saveTaskData?.(recovery);
      }
      if (job.state === "failed" && job.error_code === "thermal_stop") failGeneration("GPU 温控已中止本次生成（thermal_stop）");
      if (job.state === "failed" && job.error_code === "external_gpu_busy") failGeneration("GPU 被其他任务占用，Bridge 已结束本次排队");
    }
    if (job.state === "completed") return download(context, baseUrl, job);
    if (job.state === "failed") failGeneration("H3 视频任务失败（" + (job.error_code ?? "generation_failed") + "）");
    if (job.state === "cancelled") failGeneration("H3 视频排队任务已在 ComfyBridge 取消");
    if (job.state === "unknown") throw new Error("H3 视频提交状态待核对，可恢复原任务");
    await wait(context.signal);
  }
  const phase = recovery.retake ? (rendering ? "渲染" : "排队") : "H3 视频";
  throw new Error("等待" + phase + "超时，可恢复原任务继续取片");
}

function imageJob(request: OmniRequest) {
  const references = request.images ?? [];
  const dwd = request.model === dwdModelId;
  if (request.videos?.length || request.audios?.length) failGeneration("H3 视频的参考素材仅接受图片");
  if ((!dwd && request.model !== modelId) || (request.duration !== undefined && request.duration !== 5)) {
    failGeneration("请选用 H3 Omni 或 H3 DWD，成片约 5 秒");
  }
  if (dwd && (references.length || (!request.firstFrame && !request.lastFrame))) {
    failGeneration("H3 DWD 需要首帧或尾帧，独立参考图请用 H3 Omni");
  }
  const workflow = dwd ? "h3-dwd-fl2va-v1" : references.length ? "h3-omni-multiref-hybrid-v1" : "h3-omni-hybrid-v1";
  const input = {
    prompt: dwd ? request.prompt : request.prompt.replace(/\{\{ref (\d+)\}\}/g, "<Picture $1>"),
    first_frame: mediaBase64(request.firstFrame),
    last_frame: mediaBase64(request.lastFrame),
    resolution: request.resolution,
    ...(references.length ? { reference_images: references.map(mediaBase64) } : {}),
    ...(dwd ? { generate_audio: request.generateAudio ?? true } : {}),
  };
  return { workflow, input };
}

function retakeJob(request: OmniRequest) {
  const mode = request.other?.retakeMode;
  const duration = request.duration;
  if ((mode !== "recreate" && mode !== "transfer") || typeof duration !== "number" || !Number.isFinite(duration)
      || duration < 4 || duration > 15 || request.images?.length !== 1 || request.videos?.length !== 1
      || (request.audios?.length ?? 0) > 1 || (mode === "recreate" && (!request.firstFrame || !request.lastFrame))) {
    failGeneration("请使用本地片段重拍节点，选择 4–15 秒，并提供整段视频和一张主体参考图");
  }
  return {
    workflow: "h3-omni-retake-v1",
    input: {
      mode, prompt: request.prompt, target_frames: Math.round(duration * 24),
      ...(request.resolution ? { resolution: request.resolution } : {}),
      ...(request.firstFrame ? { first_frame: "data:image/png;base64," + mediaBase64(request.firstFrame) } : {}),
      ...(request.lastFrame ? { last_frame: "data:image/png;base64," + mediaBase64(request.lastFrame) } : {}),
      reference_images: request.images.map(item => "data:image/png;base64," + mediaBase64(item)),
      reference_videos: request.videos.map(item => "data:video/mp4;base64," + mediaBase64(item)),
      ...(request.audios?.length ? { reference_audios: request.audios.map(item => "data:audio/wav;base64," + mediaBase64(item)) } : {}),
    },
  };
}

export default {
  id: "h3Omni",
  label: "ComfyBridge · H3 Omni / DWD",
  version: "1.10.0",
  readme: "在「首尾帧＋参考图」节点使用 H3 Omni 或两步 H3 DWD。DWD 使用单首帧、单尾帧或双帧，生成音轨默认开启，可显式关闭。首尾帧各一张，独立参考图最多 9 张，合计最多 11 张。已启用实测档位的 Bridge 在尺寸留空时按画幅生成约 480p。可选择预设或填宽×高，Bridge 按素材总像素及渲染和编码开销放行。回执包含成片尺寸、调整原因与慢速提示。输入 @ 引用参考图。普通视频为 124 帧、24 fps。「本地片段重拍」使用独立模型，支持已启用的 4–15 秒整段档位。",
  rules: [
    { type: "input", field: "baseUrl", title: "Bridge 地址", value: "" },
    { type: "input", field: "apiKey", title: "Bridge 密钥", value: "", props: { type: "password", showPassword: true } },
  ],
  models: [{
    id: "h3-omni",
    label: "H3 Omni",
    type: "video",
    mode: ["startEndRequired"],
    durationResolutionMap: [
      { duration: [5], resolution: ["864x486", "1024x576"], ratio: ["16:9"] },
      { duration: [5], resolution: ["486x864", "576x1024", "720x1280"], ratio: ["9:16"] },
      { duration: [5], resolution: ["480x480", "700x700"], ratio: ["1:1"] },
    ],
    frameImageInputs: {
      customResolution: true,
      maxTotalImages: 11,
      maxReferenceImages: 9,
      allowReferenceOnly: true,
    },
  }, {
    id: "h3-dwd",
    label: "H3 DWD · 两步",
    type: "video",
    audio: "optional",
    mode: ["startEndRequired"],
    durationResolutionMap: [
      { duration: [5], resolution: ["864x486", "1024x576", "1280x720"], ratio: ["16:9"] },
      { duration: [5], resolution: ["486x864", "576x1024", "720x1280"], ratio: ["9:16"] },
      { duration: [5], resolution: ["480x480", "700x700"], ratio: ["1:1"] },
    ],
    frameImageInputs: {
      customResolution: true,
      maxTotalImages: 2,
      maxReferenceImages: 0,
      allowReferenceOnly: false,
    },
  }, {
    id: "h3-omni-retake", label: "H3 Omni · 本地片段重拍", type: "video", audio: true,
    mode: [["imageReference:1", "videoReference:1", "audioReference:1"]],
  }],
  async generateVideo(this: Context, request: OmniRequest) {
    const retake = request.model === retakeModelId;
    const shot = retake ? retakeJob(request) : undefined;
    const { workflow, input } = shot ?? imageJob(request);
    const baseUrl = bridgeUrl(this.config.baseUrl);
    if (request.model === dwdModelId && !request.resolution && request.ratio) {
      Object.assign(input, { aspect_ratio: request.ratio });
    } else if (!retake && !request.resolution && request.ratio) {
      let supportsAspectRatio: boolean;
      try {
        const capabilities = await call(this, baseUrl, capabilitiesPath);
        supportsAspectRatio = capabilities.ok;
        await capabilities.body?.cancel();
      } catch (cause) {
        this.signal?.throwIfAborted();
        failGeneration(`未提交视频。无法查询 Bridge 的画幅能力：${cause instanceof Error ? cause.message : String(cause)}`);
      }
      if (!supportsAspectRatio) failGeneration("未提交视频。此 Bridge 需要显式指定成片宽×高才能保留所选画幅。");
      Object.assign(input, { aspect_ratio: request.ratio });
    }
    const key = request.other?.requestKey;
    if (retake && (typeof key !== "string" || !taskIdPattern.test(key))) failGeneration("本地片段重拍缺少已保存的请求 ID");
    const requestKey = retake && typeof key === "string" ? key : Date.now().toString(36) + "." + Math.random().toString(36).slice(2) + "." + Math.random().toString(36).slice(2);
    const recovery: Recovery = { baseUrl, requestKey, ...(retake ? { retake: true } : {}) };
    await this.saveTaskData?.(shot ? { ...recovery, retryInput: shot.input } : recovery);
    const job = await submit(this, recovery, workflow, input);
    const preparation = retake ? undefined : readPreparation(job);
    const accepted = { ...recovery, taskId: job.task_id, ...(preparation ? { preparation } : {}) };
    await this.saveTaskData?.(accepted);
    return retrieve(this, accepted);
  },
  resumeTask(this: Context, recovery: Recovery) {
    return retrieve(this, recovery);
  },
};
