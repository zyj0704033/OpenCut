import type { Asset, Draft } from '@opencut/core';
import type { CameraAnalyzer } from './motion.ts';

// ---------- 帧来源（B 实现，A 消费） ----------

/** 一帧可上传为纹理的画面。所有权在 FrameSource：到同一 stream 的下一次请求之前有效，渲染器应收到即上传，不要 close。 */
export interface MediaFrame {
  source: VideoFrame | ImageBitmap | OffscreenCanvas | HTMLCanvasElement | HTMLVideoElement;
  /** 显示尺寸：已计入 rotation 和像素宽高比 */
  width: number;
  height: number;
  /** 把 source 顺时针转多少度才是正确方向 */
  rotation: 0 | 90 | 180 | 270;
  /** 内容标识；与上次相同即可复用纹理 */
  key: string;
}
export interface FrameRequest {
  asset: Asset;
  /** 素材时刻（浮点毫秒）。取「显示时间戳 <= sourceMs + FRAME_TOLERANCE_MS」的最后一帧 */
  sourceMs: number;
  /** 解码流标识，传 clip.id。同一素材被多处使用时各自保持解码进度 */
  stream: string;
}
export interface FrameSource {
  /** 精确取帧，用于导出、定位和缩略图。素材丢失或损坏时返回 null；任何情况下都必须在有限时间内结束，不抛错 */
  getFrame(request: FrameRequest): Promise<MediaFrame | null>;
  /** 同步取当前最接近的可用帧，用于播放；没有则 null。同时提示解码器向前预读 */
  peekFrame(request: FrameRequest): MediaFrame | null;
  /** 释放不再使用的解码流。被释放流上未完成的 getFrame 必须以 null 结束，不能悬而不决 */
  retain(streams: ReadonlySet<string>): void;
  dispose(): void;
}

// ---------- 播放（B 实现） ----------

/** 播放控制。时间、播放状态写入 playbackStore；草稿、时间线、监看对象从 editorStore 读取并自行订阅。 */
export interface PlaybackController {
  /** 绑定预览画布；传 null 解绑。画布像素尺寸由 setViewport 决定 */
  attach(canvas: HTMLCanvasElement | null): void;
  /** 预览输出像素尺寸 */
  setViewport(size: { width: number; height: number }): void;
  play(): void;
  pause(): void;
  toggle(): void;
  /** 定位（毫秒，自动对齐帧并限制在时长内）。返回画面已更新到该时刻（被更新的定位取代时也会 resolve） */
  seek(timeMs: number): Promise<void>;
  /** 预览轴：不移动播放头，临时画出时间线某一刻；null 恢复。播放中或正在监看素材时忽略 */
  scrub(timeMs: number | null): void;
  /** 前进/后退若干帧 */
  step(frames: number): void;
  /** 重画当前帧，例如字体或抠像结果就绪后 */
  refresh(): void;
  /** 渲染选项（对比原图、编辑文字时隐藏该片段等），立即生效 */
  setRenderOptions(options: import('./render.ts').RenderOptions): void;
  /** 取预览画面某点颜色，坐标为画布归一化 0..1；用于取色器 */
  pickColor(x: number, y: number): string | null;
  /** 当前输出电平 0..1，用于音量表 */
  getLevels(): { left: number; right: number };
  dispose(): void;
}

// ---------- 分析与缩略图（B 实现，C/D/F 消费） ----------

export interface Waveform {
  /** 每秒多少个峰值 */
  rate: number;
  /** 每个窗口的最大绝对值 0..1 */
  peaks: Float32Array;
}
export interface PcmAudio { sampleRate: number; /** 每声道一段，长度相同 */ channels: Float32Array<ArrayBuffer>[] }

export type ProbedAsset = Pick<Asset, 'type' | 'mimeType' | 'sizeBytes' | 'durationMs' | 'width' | 'height' | 'fps' | 'hasAudio' | 'codec' | 'hasAlpha'> & { /** 能导入但有缺失时的中文说明 */ warning?: string };
/** message 为可直接展示的中文原因 */
export class MediaError extends Error { override name = 'MediaError'; }

export interface MediaEngine {
  /** 识别文件类型并读取元数据；不支持时抛 MediaError */
  probe(file: Blob, name: string): Promise<ProbedAsset>;
  /** 独立的取帧器；预览、导出、缩略图各用各的 */
  createFrameSource(): FrameSource;
  /** 素材某时刻的缩略图。height 为像素高，内部会归并到少数几档并缓存；失败返回 null */
  getThumbnail(asset: Asset, sourceMs: number, height: number): Promise<ImageBitmap | null>;
  /** 已缓存的缩略图，没有则 null 并在后台生成；完成后触发 onUpdate */
  peekThumbnail(asset: Asset, sourceMs: number, height: number): ImageBitmap | null;
  getWaveform(asset: Asset): Promise<Waveform | null>;
  peekWaveform(asset: Asset): Waveform | null;
  /** 缩略图或波形有新结果时通知（已合并频率） */
  onUpdate(listener: () => void): () => void;
  /** 解码素材音频，供识别与分析；无音轨返回 null */
  decodeAudio(asset: Asset, options?: { sampleRate?: number; mono?: boolean; fromMs?: number; toMs?: number }): Promise<PcmAudio | null>;
  /** 离线混音，与预览、导出同一条音频链路 */
  renderAudio(draft: Draft, options?: { sequenceId?: string; fromMs?: number; toMs?: number; sampleRate?: number; signal?: AbortSignal }): Promise<PcmAudio>;
  /** 镜头运动分析，供防抖 */
  readonly camera: CameraAnalyzer;
  readonly player: PlaybackController;
  readonly exporter: Exporter;
}

// ---------- 导出（B 实现，D 提供界面） ----------

/** 只含声音的导出格式。m4a 为 AAC，仅在浏览器能编码 AAC 时出现在 getCapabilities().formats 中 */
export const AUDIO_FORMATS = ['m4a', 'mp3', 'wav'] as const;
export type AudioFormat = (typeof AUDIO_FORMATS)[number];
export const isAudioFormat = (format: ExportOptions['format']): format is AudioFormat => (AUDIO_FORMATS as readonly string[]).includes(format);

export interface ExportOptions {
  /** 文件名，不含扩展名 */
  name: string;
  /** 为 AUDIO_FORMATS 之一时只导出声音，忽略画面相关的各项 */
  format: 'mp4' | 'webm' | 'gif' | AudioFormat;
  width: number;
  height: number;
  fps: number;
  videoCodec: 'h264' | 'hevc' | 'vp9' | 'av1';
  videoBitrate: number;
  /** wav 忽略此项 */
  audioBitrate: number;
  /** 仅音频格式；缺省 48000 */
  audioSampleRate?: 44100 | 48000;
  /** 仅音频格式；1 为合并成单声道，缺省 2 */
  audioChannels?: 1 | 2;
  /** 缺省导出全部 */
  range?: { startMs: number; endMs: number };
}
export interface ExportProgress { phase: 'prepare' | 'audio' | 'video' | 'finalize'; /** 0..1 */ ratio: number; /** 预计剩余毫秒 */ etaMs: number | null }
export interface ExportResult {
  blob: Blob; fileName: string; mimeType: string; durationMs: number;
  /** 实际采用的编码；音频优先 AAC，不可用时为 Opus */
  videoCodec: string | null; audioCodec: string | null;
  /** 导出完成但内容有缺憾时的中文说明 */
  warning?: string;
}
export interface ExportCapabilities {
  formats: ExportOptions['format'][]; videoCodecs: ExportOptions['videoCodec'][]; maxHeight: number;
  /** 各容器中的声音会用什么编码。mp4 为 'opus' 说明浏览器不能编码 AAC，导出前应告知用户部分播放器没有声音 */
  audioCodecs: { mp4: 'aac' | 'opus' | null; webm: 'opus' | null };
}
export interface Exporter {
  getCapabilities(): Promise<ExportCapabilities>;
  /** 失败抛 MediaError；取消时抛 AbortError */
  run(draft: Draft, options: ExportOptions, hooks?: { onProgress?: (p: ExportProgress) => void; signal?: AbortSignal }): Promise<ExportResult>;
}
