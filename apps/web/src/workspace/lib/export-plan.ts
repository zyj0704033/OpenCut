import { canvasSizeForAspect, type Canvas, type Size } from '@opencut/core';
import type { AudioFormat, ExportCapabilities, ExportOptions } from '@/contracts';

export type ExportKind = 'video' | 'gif' | 'audio';
export type BitrateTier = 'low' | 'recommended' | 'high' | 'custom';
/** 导出对话框的选择，会记住供下次使用 */
export interface ExportPrefs {
  kind: ExportKind; format: 'mp4' | 'webm'; audioFormat: AudioFormat; codec: ExportOptions['videoCodec'];
  /** 短边像素；0 为与画布相同 */
  shortSide: number; /** 0 为与画布相同 */ fps: number;
  tier: BitrateTier; customMbps: number; audioKbps: number; sampleRate: 44100 | 48000; channels: 1 | 2; gifShortSide: number; gifFps: number;
}
export const DEFAULT_EXPORT: ExportPrefs = { kind: 'video', format: 'mp4', audioFormat: 'mp3', codec: 'h264', shortSide: 0, fps: 0, tier: 'recommended', customMbps: 10, audioKbps: 192, sampleRate: 48000, channels: 2, gifShortSide: 360, gifFps: 15 };
export const RESOLUTIONS: { value: number; label: string }[] = [
  { value: 480, label: '480P' }, { value: 720, label: '720P' }, { value: 1080, label: '1080P' }, { value: 1440, label: '2K' }, { value: 2160, label: '4K' },
];
export const CODEC_LABELS: Record<ExportOptions['videoCodec'], string> = { h264: 'H.264', hevc: 'HEVC', vp9: 'VP9', av1: 'AV1' };
export const CODECS_FOR: Record<ExportPrefs['format'], readonly ExportOptions['videoCodec'][]> = { mp4: ['h264', 'hevc', 'av1'], webm: ['vp9', 'av1'] };
const EFFICIENCY: Record<ExportOptions['videoCodec'], number> = { h264: 1, hevc: 0.62, vp9: 0.66, av1: 0.5 };
const TIERS: Record<Exclude<BitrateTier, 'custom'>, number> = { low: 0.5, recommended: 1, high: 2 };

/** 画质与体积平衡的码率：以 1080p30 H.264 约 10Mbps 为基准，高分辨率和高帧率按次线性增长 */
export function videoBitrate(size: Size, fps: number, codec: ExportOptions['videoCodec'], tier: Exclude<BitrateTier, 'custom'>): number {
  const pixels = (size.width * size.height) / (1920 * 1080);
  return Math.round((10e6 * pixels ** 0.85 * (fps / 30) ** 0.7 * EFFICIENCY[codec] * TIERS[tier]) / 1e5) * 1e5;
}
export const outputSize = (canvas: Pick<Canvas, 'width' | 'height'>, shortSide: number): Size =>
  !shortSide || Math.min(canvas.width, canvas.height) === shortSide ? { width: Math.round(canvas.width / 2) * 2, height: Math.round(canvas.height / 2) * 2 } : canvasSizeForAspect(canvas.width / canvas.height, shortSide);

/** 选定的格式不可用时依次退到 mp3、wav */
const pickAudioFormat = (wanted: AudioFormat, formats: readonly ExportOptions['format'][]): AudioFormat => [wanted, 'mp3' as const, 'wav' as const].find((f) => formats.includes(f)) ?? 'wav';
/** 把选择换成引擎参数；当前设备不支持的编码自动换成可用的 */
export function planExport(prefs: ExportPrefs, canvas: Canvas, name: string, capabilities: ExportCapabilities | null, range?: ExportOptions['range']): ExportOptions {
  const base = { name, audioBitrate: prefs.audioKbps * 1000, ...(range ? { range } : {}) };
  if (prefs.kind === 'gif') {
    const size = outputSize(canvas, prefs.gifShortSide);
    return { ...base, format: 'gif', ...size, fps: prefs.gifFps, videoCodec: 'h264', videoBitrate: 0 };
  }
  const formats = capabilities?.formats ?? ['mp4'];
  const format = formats.includes(prefs.format) ? prefs.format : formats.includes('mp4') ? 'mp4' : 'webm';
  const usable = CODECS_FOR[format].filter((c) => !capabilities || capabilities.videoCodecs.includes(c));
  const videoCodec = usable.includes(prefs.codec) ? prefs.codec : usable[0] ?? CODECS_FOR[format][0]!;
  const size = outputSize(canvas, prefs.shortSide), fps = prefs.fps || canvas.fps;
  if (prefs.kind === 'audio') return { ...base, format: pickAudioFormat(prefs.audioFormat, formats), audioSampleRate: prefs.sampleRate, audioChannels: prefs.channels, ...size, fps, videoCodec, videoBitrate: 0 };
  return { ...base, format, ...size, fps, videoCodec, videoBitrate: prefs.tier === 'custom' ? Math.round(prefs.customMbps * 1e6) : videoBitrate(size, fps, videoCodec, prefs.tier) };
}
/** 预计文件大小（字节）；GIF 与画面内容强相关，只给粗略估计 */
export function estimateBytes(o: ExportOptions, durationMs: number): number {
  const seconds = durationMs / 1000;
  if (o.format === 'wav') return seconds * (o.audioSampleRate ?? 48000) * (o.audioChannels ?? 2) * 2;
  if (o.format === 'mp3' || o.format === 'm4a') return (seconds * o.audioBitrate) / 8;
  if (o.format === 'gif') return seconds * o.fps * o.width * o.height * 0.35;
  return (seconds * (o.videoBitrate + o.audioBitrate)) / 8;
}
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = bytes / 1024, i = 0;
  while (v >= 1000 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000)), p = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
}
