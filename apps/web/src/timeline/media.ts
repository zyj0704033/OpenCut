import { clipEnd, clipToSourceTime, mainTrack, type Asset, type Clip, type Draft } from '@opencut/core';
import type { Waveform } from '@/contracts';
import { services } from '@/app/services.ts';

/** 片段某时刻的画面来自哪个素材的哪一刻。复合片段取其主轨内容 */
export function pictureAt(draft: Draft, clip: Clip, localMs: number, depth = 0): { asset: Asset; ms: number } | null {
  if (clip.type === 'image') { const asset = draft.assets[clip.assetId]; return asset ? { asset, ms: 0 } : null; }
  if (clip.type === 'video') { const asset = draft.assets[clip.assetId]; return asset ? { asset, ms: clip.freezeMs ?? clipToSourceTime(clip, localMs) } : null; }
  if (clip.type !== 'compound' || depth > 4) return null;
  const inner = draft.compounds[clip.compoundId], at = clipToSourceTime(clip, localMs);
  if (!inner) return null;
  const hit = [mainTrack(inner), ...inner.tracks.filter((t) => t.type === 'video' && !t.main)].flatMap((t) => t.clips).find((c) => c.startMs <= at && clipEnd(c) > at);
  return hit ? pictureAt(draft, hit, at - hit.startMs, depth + 1) : null;
}

/** 按文件而不是素材 ID 记：每个草稿里都有 asset_1，换草稿后不能张冠李戴 */
const fileOf = (asset: Asset): string => JSON.stringify(asset.source);
/** 每个素材最近用到的缩略图，用于新图未就绪时先以相近画面顶替 */
const recent = new Map<string, { ms: number; image: ImageBitmap }[]>();
const usable = (image: ImageBitmap) => image.width > 0;

/** 取缩略图；exact 为 false 表示仍在生成，先返回相近的一张（可能没有） */
export function thumbnail(asset: Asset, ms: number, height: number, request = true): { image: ImageBitmap | null; exact: boolean } {
  const file = fileOf(asset);
  let list = recent.get(file);
  if (!list) recent.set(file, (list = []));
  const image = request ? services().media.peekThumbnail(asset, ms, height) : null;
  if (image && usable(image)) {
    const at = list.findIndex((x) => x.ms === ms);
    if (at >= 0) list[at] = { ms, image }; else list.push({ ms, image });
    if (list.length > 80) list.shift();
    return { image, exact: true };
  }
  let best: { ms: number; image: ImageBitmap } | null = null;
  for (const x of list) if (usable(x.image) && (!best || Math.abs(x.ms - ms) < Math.abs(best.ms - ms))) best = x;
  return { image: best?.image ?? null, exact: false };
}
const analysed = new Set<string>();
/** 已有的波形。较长的声音边分析边给出前半段，whole 为 false 时稍后还要重画 */
export function waveform(asset: Asset, request = true): { wave: Waveform | null; whole: boolean } {
  if (!request) return { wave: null, whole: false };
  const { media } = services(), file = fileOf(asset);
  if (!analysed.has(file)) void media.getWaveform(asset).then((w) => { if (w) analysed.add(file); });
  return { wave: media.peekWaveform(asset), whole: analysed.has(file) };
}

// ---------- 绘制调度 ----------

const waiting = new Set<() => void>(), queue = new Set<() => void>();
let frame = 0, spent = 0, spentAt = -1, listening = false;
/** 每帧绘制预算：超出的排到后续帧，缩放和滚动保持跟手 */
const BUDGET_MS = 9;
function run(draw: () => void): void { const t = performance.now(); draw(); spent += performance.now() - t; }
function flush(): void {
  frame = 0; spent = 0; spentAt = performance.now();
  for (const draw of [...queue]) { if (spent > BUDGET_MS) break; queue.delete(draw); run(draw); }
  if (queue.size) frame = requestAnimationFrame(flush);
}
/** 立即绘制；本帧预算已用完则排队 */
export function drawSoon(draw: () => void): void {
  const now = performance.now();
  if (now - spentAt > 14) { spent = 0; spentAt = now; }
  if (spent <= BUDGET_MS && !queue.size) { run(draw); return; }
  queue.add(draw);
  frame ||= requestAnimationFrame(flush);
}
/** 素材数据未齐的片段登记在此，有新缩略图或波形时重画 */
export function awaitMedia(draw: () => void): void {
  waiting.add(draw);
  if (listening) return;
  listening = true;
  services().media.onUpdate(() => { const list = [...waiting]; waiting.clear(); list.forEach(drawSoon); });
}
export function forget(draw: () => void): void { waiting.delete(draw); queue.delete(draw); }

/** 缩放手势进行中：只用现成缩略图，停下后补齐，避免为一闪而过的比例排队解码 */
export const zooming = { active: false };
let settle = 0;
export function markZooming(): void {
  zooming.active = true;
  clearTimeout(settle);
  settle = window.setTimeout(() => { zooming.active = false; const list = [...waiting]; waiting.clear(); list.forEach(drawSoon); }, 140);
}
