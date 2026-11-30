type OmniInput = { type: "base64"; data: string; mimeType: string } | { type: "binary"; data: Uint8Array; mimeType: string };
type OmniRequest = {
  model: string;
  prompt: string;
  images?: OmniInput[];
  firstFrame?: OmniInput;
  lastFrame?: OmniInput;
  videos?: unknown[];
  audios?: unknown[];
  duration?: number;
  resolution?: string;
  ratio?: string;
  mode?: string | string[];
};
type Recovery = { baseUrl: string; requestKey: string; taskId?: string };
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
  result?: { bytes: number; sha256: string };
};

const modelId = "h3-omni";
const taskIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const maxPngBytes = 16 * 1024 * 1024;
const maxReferenceImages = 9;
const maxVideoBytes = 100 * 1024 * 1024;

function bridgeUrl(value: string) {
  const url = new URL(value.trim());
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("请填写不含凭据或查询参数的 ComfyBridge HTTP 地址");
  }
  return url.href.replace(/\/+$/, "");
}

function png(frame: OmniInput | undefined, label: string) {
  if (!frame || frame.mimeType !== "image/png" || (frame.type !== "binary" && frame.type !== "base64")) {
    failGeneration("H3 Omni 的" + label + "须为 PNG");
  }
  const input = frame.type === "base64" ? frame.data.replace(/^data:image\/png;base64,/, "") : frame.data;
  if (typeof input === "string" ? input.length > Math.ceil(maxPngBytes / 3) * 4 : input.byteLength > maxPngBytes) {
    failGeneration("H3 Omni 的" + label + "超过 16 MiB");
  }
  const data = typeof input === "string" ? Buffer.from(input, "base64") : Buffer.from(input);
  if (data.length < 24 || data.length > maxPngBytes || data.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    failGeneration("H3 Omni 的" + label + "须为不超过 16 MiB 的有效 PNG");
  }
  return data;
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
  if (response.ok) return response;
  const error = await response.json().catch(() => null) as { error?: { code?: string } } | null;
  const code = error?.error?.code;
  if (response.status === 401) throw new Error("ComfyBridge 拒绝了供应商凭据");
  if (code === "queue_full") failGeneration("ComfyBridge 队列已满，请稍后再提交");
  if (code === "unknown_workflow" || (response.status === 404 && path === "/api/v1/jobs" && init?.method === "POST")) {
    failGeneration("ComfyBridge 尚未启用所需的 H3 Omni 工作流，请升级 Bridge 并启用 H3 Omni");
  }
  if (code === "invalid_request" || code === "request_conflict" || code === "request_too_large") {
    failGeneration("ComfyBridge 拒绝本次输入（" + code + "）");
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

async function retrieve(context: Context, recovery: Recovery) {
  const baseUrl = bridgeUrl(context.config.baseUrl);
  if (baseUrl !== recovery.baseUrl) throw new Error("请切回原 ComfyBridge 地址后恢复任务");
  let taskId = recovery.taskId;
  if (!taskId) {
    const query = new URLSearchParams({ request_key: recovery.requestKey });
    const response = await call(context, baseUrl, "/api/v1/jobs?" + query);
    taskId = (await response.json() as { items: Job[] }).items[0]?.task_id;
  }
  if (!taskId || !taskIdPattern.test(taskId)) throw new Error("暂未查到原任务，请按原请求核对 Bridge 队列");
  const deadline = Date.now() + 25 * 60 * 1000;
  while (Date.now() < deadline) {
    const response = await call(context, baseUrl, "/api/v1/jobs/" + taskId);
    const job = await response.json() as Job;
    if (job.task_id !== taskId) throw new Error("ComfyBridge 回执与原任务不符");
    if (job.state === "completed") return download(context, baseUrl, job);
    if (job.state === "failed") failGeneration("H3 Omni 任务失败（" + (job.error_code ?? "generation_failed") + "）");
    if (job.state === "cancelled") failGeneration("H3 Omni 排队任务已在 ComfyBridge 取消");
    if (job.state === "unknown") throw new Error("H3 Omni 提交状态待核对，可恢复原任务");
    await wait(context.signal);
  }
  throw new Error("等待 H3 Omni 超时，可恢复原任务继续取片");
}

export default {
  id: "h3Omni",
  label: "ComfyBridge · H3 Omni",
  version: "1.3.0",
  readme: "在独立的「首尾帧＋参考图」节点选择 H3 Omni，将 PNG 分别接入首帧、尾帧以及参考图三个输入。接入 1–9 张参考图后可选择 832×480，在提示词中输入 @ 选择参考图。视频 API 可用 `<Picture N>` 引用第 N 张图。5 秒档实际输出 124 帧、24 fps（约 5.17 秒）。",
  rules: [
    { type: "input", field: "baseUrl", title: "Bridge 地址", value: "" },
    { type: "input", field: "apiKey", title: "Bridge 密钥", value: "", props: { type: "password", showPassword: true } },
  ],
  models: [{
    id: "h3-omni",
    label: "H3 Omni",
    type: "video",
    mode: ["startEndRequired"],
    durationResolutionMap: [{ duration: [5], resolution: ["768x448"], ratio: ["12:7"] }],
    frameImageInputs: {
      maxReferenceImages: 9,
      durationResolutionMapWithReferences: [
        { duration: [5], resolution: ["768x448"], ratio: ["12:7"] },
        { duration: [5], resolution: ["832x480"], ratio: ["26:15"] },
      ],
    },
  }],
  async generateVideo(this: Context, request: OmniRequest) {
    const references = request.images ?? [];
    if (references.length > maxReferenceImages) failGeneration("H3 Omni 最多接受 9 张参考图");
    if (request.videos?.length || request.audios?.length) failGeneration("H3 Omni 的参考素材仅接受 PNG 图片");
    const pictureCount = references.length || 1;
    const prompt = request.prompt.trim().replace(/\{\{ref (\d+)\}\}/g, (_match, index: string) => {
      if (Number(index) < 1 || Number(index) > pictureCount) failGeneration("H3 Omni 的参考图 " + index + " 未连接");
      return `<Picture ${Number(index)}>`;
    });
    const uses480p = references.length > 0 && request.resolution === "832x480";
    const resolution = uses480p ? "832x480" : "768x448";
    const ratio = uses480p ? "26:15" : "12:7";
    if (request.model !== modelId
        || (request.duration !== undefined && request.duration !== 5)
        || (request.resolution !== undefined && request.resolution !== resolution)
        || (request.ratio !== undefined && request.ratio !== ratio)
        || (request.mode !== undefined && request.mode !== "startEndRequired")) {
      failGeneration("H3 Omni 支持 5 秒、768×448，含参考图时也可选择 832×480");
    }
    if (!prompt || [...prompt].length > 8000) failGeneration("H3 Omni 的提示词须为 1–8000 个字符");
    if ([...prompt.matchAll(/<Picture\s+(\d+)>/gi)].some(([, index]) => Number(index) < 1 || Number(index) > pictureCount)) {
      failGeneration("H3 Omni 的图片引用编号须在 1 到 " + pictureCount + " 之间");
    }
    let imageBytes = 0;
    const [first, last, ...referenceImages] = [request.firstFrame, request.lastFrame, ...references].map((image, index) => {
      const data = png(image, index === 0 ? "首帧" : index === 1 ? "尾帧" : "参考图 " + (index - 1));
      imageBytes += data.byteLength;
      if (imageBytes > 2 * maxPngBytes) failGeneration("H3 Omni 的首尾帧和参考图合计须在 32 MiB 以内");
      return data.toString("base64");
    });
    const workflow = referenceImages.length ? "h3-omni-multiref-hybrid-v1" : "h3-omni-hybrid-v1";
    const input = {
      prompt, first_frame: first, last_frame: last,
      ...(referenceImages.length ? { reference_images: referenceImages } : {}),
      ...(uses480p ? { resolution } : {}),
    };
    const baseUrl = bridgeUrl(this.config.baseUrl);
    // ACT: This key correlates one invocation; Bridge mints the durable UUID and checks authorization separately.
    const requestKey = Date.now().toString(36) + "." + Math.random().toString(36).slice(2) + "." + Math.random().toString(36).slice(2);
    const recovery: Recovery = { baseUrl, requestKey };
    await this.saveTaskData?.(recovery);
    const response = await call(this, baseUrl, "/api/v1/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Idempotency-Key": requestKey },
      body: new Blob([JSON.stringify({ workflow, input })]),
    });
    const { task_id: taskId } = await response.json() as Job;
    if (!taskIdPattern.test(taskId)) throw new Error("ComfyBridge 返回的任务 ID 无效，可按原请求键核对");
    const accepted = { ...recovery, taskId };
    await this.saveTaskData?.(accepted);
    return retrieve(this, accepted);
  },
  resumeTask(this: Context, recovery: Recovery) {
    return retrieve(this, recovery);
  },
};
