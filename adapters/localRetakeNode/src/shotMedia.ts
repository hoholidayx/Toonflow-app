import type { BrowserFfmpegFactory, NodeMediaValue } from "@toonflow/nodes-scaffold/runtime";
import { probeMedia, runCommand } from "@toonflow/node-shared/mediaCommands";

export type RetakeMode = "recreate" | "transfer";
export type SoundMode = "generated" | "original" | "silent";
export type Selection = { source: string; start: number; end: number };
export type RetakeInputs = { subject?: NodeMediaValue; first?: NodeMediaValue; last?: NodeMediaValue; audio?: NodeMediaValue };

export function validateSelection(start: number, end: number, duration = Infinity) {
  const length = end - start;
  if (![start, end].every(Number.isFinite) || start < 0 || end > duration + 0.000001 || length < 4 - 0.000001 || length > 15 + 0.000001) {
    throw new Error("请选择原片内连续的 4–15 秒");
  }
  return length;
}

function fraction(value: unknown) {
  const [a, b = "1"] = String(value).split(/[/:]/);
  const result = Number(a) / Number(b);
  return Number.isFinite(result) && result > 0 ? result : 0;
}

export async function inspectSource(ffmpeg: BrowserFfmpegFactory, path: string, signal?: AbortSignal) {
  const media = await probeMedia(ffmpeg, path, signal);
  const video = media.streams.find(stream => stream.codec_type === "video" && !stream.disposition?.attached_pic);
  if (!video?.width || !video.height) throw new Error("原片缺少有效的视频流");
  const duration = Number(video.duration) > 0 ? Number(video.duration) : Number(media.format.duration);
  const rate = fraction(video.avg_frame_rate) || fraction(video.r_frame_rate);
  if (!Number.isFinite(duration) || duration <= 0 || !rate) throw new Error("无法确定原片的时长或帧率");
  const sideData = video.side_data_list as { rotation?: number }[] | undefined;
  const matrixRotation = Array.isArray(sideData) ? sideData.find(item => item.rotation !== undefined)?.rotation : undefined;
  const rotation = Number(matrixRotation ?? video.rotation ?? video.tags?.rotate ?? 0);
  const rotated = Math.abs(rotation % 180) === 90;
  const displayWidth = video.width * (fraction(video.sample_aspect_ratio) || 1);
  const width = Math.max(2, 2 * Math.round((rotated ? video.height : displayWidth) / 2));
  const height = Math.max(2, 2 * Math.round((rotated ? displayWidth : video.height) / 2));
  const containerDuration = Number(media.format.duration);
  const timelineDuration = Number.isFinite(containerDuration) ? Math.max(duration, containerDuration) : duration;
  return { width, height, duration, timelineDuration, rate, videoIndex: video.index,
    hasAudio: media.streams.some(stream => stream.codec_type === "audio") };
}

export async function prepareShot(ffmpeg: BrowserFfmpegFactory, shot: Selection, mode: RetakeMode,
  inputs: RetakeInputs, folder: string, signal: AbortSignal) {
  const { source, start, end } = shot;
  const meta = await inspectSource(ffmpeg, source, signal);
  const length = validateSelection(start, end, meta.duration);
  if (mode === "transfer" && !inputs.subject) throw new Error("动作迁移需要一张目标主体图");
  const frames = Math.round(length * 24);
  const duration = frames / 24;
  const areaScale = Math.sqrt(768 * 448 / (meta.width * meta.height));
  const dimension = (value: number) => Math.max(32, 32 * Math.round(value * areaScale / 32));
  const resolution = `${dimension(meta.width)}x${dimension(meta.height)}`;
  const scale = Math.min(1, 384 / Math.max(meta.width, meta.height), 224 / Math.min(meta.width, meta.height));
  const even = (value: number) => Math.max(2, 2 * Math.floor(value * scale / 2));
  const clip = () => ffmpeg(source).seekInput(start).inputOptions("-t", String(length));
  const timeline = "setpts=PTS-STARTPTS,fps=24,tpad=stop_mode=clone:stop_duration=1";
  const videoPath = `${folder}/motion.mp4`;
  await runCommand(clip().output(videoPath).noAudio().videoCodec("libx264").frames(frames)
    .videoFilters(`${timeline},scale=${even(meta.width)}:${even(meta.height)},setsar=1`)
    .outputOptions("-map", `0:${meta.videoIndex}`, "-pix_fmt", "yuv420p", "-crf", "18", "-movflags", "+faststart"), signal);

  async function guide(name: string, supplied: NodeMediaValue | undefined, index?: number) {
    if (supplied?.mimeType === "image/png") return { path: supplied.url, mimeType: supplied.mimeType };
    if (!supplied && index === undefined) return undefined;
    const path = `${folder}/${name}.png`;
    const command = supplied ? ffmpeg(supplied.url) : clip().videoFilters(`${timeline},select=eq(n\\,${index}),scale=${meta.width}:${meta.height},setsar=1`);
    await runCommand(command.output(path).frames(1).noAudio().outputOptions("-map", supplied ? "0:v:0" : `0:${meta.videoIndex}`), signal);
    return { path, mimeType: "image/png" };
  }
  const subject = await guide("subject", inputs.subject, Math.floor((frames - 1) / 2));
  const firstFrame = await guide("first", inputs.first, mode === "recreate" ? 0 : undefined);
  const lastFrame = await guide("last", inputs.last, mode === "recreate" ? frames - 1 : undefined);
  let audios;
  if (inputs.audio || meta.hasAudio) {
    const path = `${folder}/sound.wav`;
    const sound = inputs.audio ? ffmpeg(inputs.audio.url) : ffmpeg(source).seekInput(start).inputOptions("-t", String(length));
    await runCommand(sound.output(path).noVideo().audioCodec("pcm_s16le").audioChannels(2).audioFrequency(32000)
      .audioFilters(`aresample=32000:first_pts=0,apad,atrim=end_sample=${Math.round(duration * 32000)},asetpts=PTS-STARTPTS`)
      .outputOptions("-map", "0:a:0"), signal);
    audios = [{ path, mimeType: "audio/wav" }];
  }
  return { duration, resolution, images: [subject!], videos: [{ path: videoPath, mimeType: "video/mp4" }], audios, firstFrame, lastFrame };
}

export async function renderSound(ffmpeg: BrowserFfmpegFactory, shot: Selection, raw: string, sound: SoundMode,
  output: string, signal: AbortSignal) {
  if (sound === "generated") return raw;
  const command = ffmpeg(raw);
  const duration = Math.round((shot.end - shot.start) * 24) / 24;
  const original = sound === "original" && (await inspectSource(ffmpeg, shot.source, signal)).hasAudio;
  if (original) command.input(shot.source).seekInput(shot.start).inputOptions("-t", String(shot.end - shot.start));
  command.output(output).videoCodec("copy").outputOptions("-map", "0:v:0", "-movflags", "+faststart");
  if (original) command.audioCodec("aac").audioFrequency(48000).audioChannels(2)
    .audioFilters(`aresample=48000:first_pts=0,apad,atrim=end_sample=${Math.round(duration * 48000)},asetpts=PTS-STARTPTS`)
    .outputOptions("-map", "1:a:0");
  else command.noAudio();
  await runCommand(command, signal);
  return output;
}

export async function joinShot(ffmpeg: BrowserFfmpegFactory, shot: Selection, replacement: string, output: string, signal: AbortSignal) {
  const source = await inspectSource(ffmpeg, shot.source, signal);
  const clip = await inspectSource(ffmpeg, replacement, signal);
  const { width, height, rate } = source;
  const total = Math.round(source.duration * rate);
  const first = Math.round(shot.start * rate);
  const last = Math.round(shot.end * rate);
  if (first < 0 || last <= first || last > total || Math.abs(clip.duration - (shot.end - shot.start)) > 1 / 24 + 0.001) {
    throw new Error("重拍片段与原片选区时长不符");
  }
  const segments = [{ input: 0, from: 0, count: first }, { input: 1, from: 0, count: last - first },
    { input: 0, from: last, count: total - last }].filter(part => part.count > 0);
  const graph: string[] = [];
  const sound = source.hasAudio || clip.hasAudio;
  segments.forEach(({ input, from, count }, i) => {
    const info = input ? clip : source;
    const fit = input === 0 ? `scale=${width}:${height},setsar=1`
      : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1`;
    graph.push(`[${input}:${info.videoIndex}]setpts=PTS-STARTPTS,fps=${rate},trim=start_frame=${from},setpts=PTS-STARTPTS,${fit},format=yuv420p,tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${count},setpts=PTS-STARTPTS[v${i}]`);
    if (sound) {
      const startSample = Math.round(from * 48000 / rate);
      const endSample = Math.round((from + count) * 48000 / rate);
      const audio = info.hasAudio ? `[${input}:a:0]aresample=48000:first_pts=0,aformat=channel_layouts=stereo,atrim=start_sample=${startSample},asetpts=PTS-STARTPTS,apad` : "anullsrc=r=48000:cl=stereo";
      graph.push(`${audio},atrim=end_sample=${endSample - startSample},asetpts=PTS-STARTPTS[a${i}]`);
    }
  });
  const labels = (kind: string) => segments.map((_, i) => `[${kind}${i}]`);
  graph.push(`${labels("v").join("")}concat=n=${segments.length}:v=1:a=0[v]`);
  if (sound) {
    const audioLabels = labels("a");
    const tailStart = Math.round(total * 48000 / rate);
    const tailSamples = Math.round(source.timelineDuration * 48000) - tailStart;
    if (source.hasAudio && tailSamples > 0) {
      graph.push(`[0:a:0]aresample=48000:first_pts=0,aformat=channel_layouts=stereo,apad,atrim=start_sample=${tailStart}:end_sample=${tailStart + tailSamples},asetpts=PTS-STARTPTS[tail]`);
      audioLabels.push("[tail]");
    }
    graph.push(`${audioLabels.join("")}concat=n=${audioLabels.length}:v=0:a=1[a]`);
  }
  const command = ffmpeg(shot.source).input(replacement).complexFilter(graph).output(output)
    .videoCodec("libx264").outputOptions("-map", "[v]", "-r", String(rate), "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart");
  if (sound) command.audioCodec("aac").audioBitrate(192).outputOptions("-map", "[a]");
  else command.noAudio();
  await runCommand(command, signal);
  const result = await inspectSource(ffmpeg, output, signal);
  if (Math.max(Math.abs(result.duration - source.duration), Math.abs(result.timelineDuration - source.timelineDuration)) > 1 / rate + 0.00001) {
    throw new Error("回贴成片时长偏差超过原片一帧");
  }
}
