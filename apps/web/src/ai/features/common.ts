import {
  ROOT, call, clipEnd, collectAudio, findClip, getSequence, isTimedClip,
  type Asset, type Clip, type Draft, type MediaSegment, type RawCall, type TimedClip,
} from '@opencut/core';
import type { FrameSource } from '@/contracts';
import { services } from '@/app/services.ts';
import { breathe, type JobContext } from '../jobs.ts';
import { sourceKey } from '../matte.ts';
import type { Span } from '../lib/spans.ts';

/** 智能功能的统一形态：读草稿、做分析，返回要执行的命令。界面和 AI 助手共用，不直接改草稿 */
export interface FeatureContext { draft: Draft; sequenceId: string; job: JobContext }
export interface FeatureResult {
  calls: RawCall[];
  /** 一句话结果，界面提示和 AI 都会看到 */
  summary: string;
  /** 历史记录标题 */
  label: string;
  /** 只给 AI 看的补充数据 */
  data?: unknown;
}
/** 条件不满足等可直接展示的提示，不算故障 */
export class Notice extends Error { override name = 'Notice'; }

export const clipsOf = (draft: Draft, sequenceId: string): Clip[] => getSequence(draft, sequenceId)?.tracks.flatMap((t) => t.clips) ?? [];
export function requireClips<T extends Clip>(ctx: FeatureContext, ids: readonly string[] | undefined, accept: (c: Clip) => c is T, what: string): T[] {
  const all = clipsOf(ctx.draft, ctx.sequenceId), found = ids?.length ? ids.map((id) => { const c = all.find((x) => x.id === id); if (!c) throw new Notice(`片段 ${id} 不在当前时间线上`); return c; }) : all;
  const ok = found.filter(accept);
  if (!ok.length) throw new Notice(ids?.length ? `所选片段不是${what}` : `时间线上没有${what}`);
  return ok;
}
export const hasSound = (draft: Draft) => (c: Clip): c is TimedClip =>
  !c.disabled && isTimedClip(c) && (c.type === 'compound' || c.type === 'audio' || (!c.audioDetached && c.freezeMs === null && Boolean(draft.assets[c.assetId]?.hasAudio)));
export const assetOf = (draft: Draft, clip: { assetId: string }): Asset => draft.assets[clip.assetId]!;
export const percent = (n: number): string => `${Math.round(n * 100)}%`;
export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} 秒`;

/** 时间线上会发声的素材段。不指定片段时排除内置音乐音效与静音片段；复合片段已展开 */
export function soundSegments(ctx: FeatureContext, clipIds?: readonly string[]): MediaSegment[] {
  const { draft, sequenceId } = ctx, wanted = clipIds?.length ? new Set(clipIds) : null;
  return collectAudio(draft, sequenceId).filter((s) => {
    if (s.reversed || !draft.assets[s.assetId]) return false;
    if (wanted) return wanted.has(s.id.split('/')[0]!) || wanted.has(s.clip.id);
    return draft.assets[s.assetId]!.source.kind !== 'resource' && s.gainAt((s.startMs + s.endMs) / 2) > 0.001;
  });
}
export const sourceSpan = (s: MediaSegment): Span => { const a = s.sourceAt(s.startMs), b = s.sourceAt(s.endMs); return { startMs: Math.max(0, Math.floor(Math.min(a, b))), endMs: Math.ceil(Math.max(a, b)) }; };
/** 素材时刻 → 时间线时刻。变速曲线、复合片段嵌套都已包含在 sourceAt 中，它单调，用二分求逆 */
export function toTimeline(s: MediaSegment, sourceMs: number): number {
  let lo = s.startMs, hi = s.endMs;
  const rising = s.sourceAt(hi) >= s.sourceAt(lo);
  for (let i = 0; i < 40 && hi - lo > 0.25; i++) { const mid = (lo + hi) / 2; if (s.sourceAt(mid) < sourceMs === rising) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
/** 只处理独立音频（旁白）时剪它自己的轨道；视频则连同字幕、贴纸一起剪 */
export function rangeCall(ctx: FeatureContext, clips: readonly Clip[], ranges: readonly Span[]): RawCall {
  const alone = clips.every((c) => c.type === 'audio' && !c.linkId);
  const trackIds = [...new Set(clips.map((c) => findClip(ctx.draft, c.id)!.track.id))];
  return call('delete_ranges', { ranges: ranges.map((r) => ({ ...r })), sequenceId: ctx.sequenceId, ...(alone ? { trackIds } : {}) });
}
export const within = (clip: Clip, s: Span): Span => ({ startMs: Math.max(clip.startMs, Math.round(s.startMs)), endMs: Math.min(clipEnd(clip), Math.round(s.endMs)) });

// ---------- 分析结果缓存 ----------

const memo = new Map<string, unknown>();
let database: Promise<IDBDatabase | null> | null = null;
const open = () => (database ??= new Promise((resolve) => {
  const r = indexedDB.open('opencut-ai-cache', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('results');
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => resolve(null);
}));
/** 同一素材的分析结果存在本机，换草稿、重开页面都能直接用 */
export async function readCache<T>(key: string): Promise<T | undefined> {
  if (memo.has(key)) return memo.get(key) as T;
  const db = await open();
  if (!db) return undefined;
  const value = await new Promise<T | undefined>((resolve) => { const r = db.transaction('results').objectStore('results').get(key); r.onsuccess = () => resolve(r.result as T | undefined); r.onerror = () => resolve(undefined); });
  if (value !== undefined) memo.set(key, value);
  return value;
}
export async function writeCache(key: string, value: unknown): Promise<void> {
  memo.set(key, value);
  const db = await open();
  if (db) await new Promise<void>((resolve) => { const t = db.transaction('results', 'readwrite'); t.objectStore('results').put(value, key); t.oncomplete = t.onerror = t.onabort = () => resolve(); });
}
export const cacheKey = (kind: string, asset: Asset, ...rest: (string | number | boolean | null)[]): string => [kind, sourceKey(asset), ...rest].join('|');

// ---------- 取帧 ----------

/** 顺序取若干时刻的小图像素。用自己的解码器，不干扰预览 */
export async function sampleFrames(asset: Asset, timesMs: readonly number[], size: { width: number; height: number }, job: JobContext, visit: (pixels: ImageData, timeMs: number, index: number) => void | Promise<void>, frames?: FrameSource): Promise<void> {
  const source = frames ?? services().media.createFrameSource(), canvas = new OffscreenCanvas(size.width, size.height), g = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    for (const [i, timeMs] of timesMs.entries()) {
      job.signal.throwIfAborted();
      const frame = await source.getFrame({ asset, sourceMs: timeMs, stream: 'ai-analysis' });
      if (!frame) continue;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.translate(size.width / 2, size.height / 2);
      g.rotate((frame.rotation * Math.PI) / 180);
      const [w, h] = frame.rotation % 180 ? [size.height, size.width] : [size.width, size.height];
      g.drawImage(frame.source, -w / 2, -h / 2, w, h);
      await visit(g.getImageData(0, 0, size.width, size.height), timeMs, i);
      if (i % 8 === 0) await breathe();
    }
  } finally { if (!frames) source.dispose(); }
}
export const smallSize = (asset: Pick<Asset, 'width' | 'height'>, long: number) => { const k = long / Math.max(asset.width || 16, asset.height || 9); return { width: Math.max(8, Math.round((asset.width || 16) * k)), height: Math.max(8, Math.round((asset.height || 9) * k)) }; };
let lastBreath = 0;
/** 距上次让出超过一帧时让出主线程 */
export const breatheEvery = async (ms = 16): Promise<void> => { if (performance.now() - lastBreath > ms) { await breathe(); lastBreath = performance.now(); } };
export { ROOT };
