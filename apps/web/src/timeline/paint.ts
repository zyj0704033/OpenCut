import { clipToSourceTime, evaluateGain, evaluateProperty, isTimedClip, type Asset, type Clip, type Draft, type TimedClip } from '@opencut/core';
import type { Waveform } from '@/contracts';
import { LABEL_H, filmTiles, volumeToLevel, waveHeight } from './geometry.ts';
import { pictureAt, thumbnail, waveform } from './media.ts';

export interface PaintArea { /** 片段内可见范围，像素 */ from: number; to: number; height: number; pxPerMs: number; /** 正在缩放时只用现成缩略图，停下再补 */ settled: boolean }

/** 视频片段是否显示自带声音的波形 */
export const showsWave = (clip: Clip, asset: Asset | undefined): boolean => clip.type === 'video' && !clip.audioDetached && clip.freezeMs === null && Boolean(asset?.hasAudio);
/** 音量线所在区域的上下边界：音频片段为整个波形区，视频片段为底部波形条；没有可调的声音时为 null */
export function volumeArea(clip: Clip, asset: Asset | undefined, height: number): { top: number; bottom: number } | null {
  if (clip.type === 'audio') return { top: LABEL_H + 1, bottom: height - 2 };
  const wave = showsWave(clip, asset) ? waveHeight(height) : 0;
  return wave ? { top: height - wave + 2, bottom: height - 2 } : null;
}

/** 画缩略图条、波形、音量线等。返回 false 表示有素材数据未就绪，稍后应重画 */
export function paintClip(canvas: HTMLCanvasElement, draft: Draft, clip: Clip, area: PaintArea): boolean {
  const width = Math.max(1, Math.ceil(area.to - area.from)), dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = Math.round(width * dpr), h = Math.round(area.height * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const g = canvas.getContext('2d')!;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, width, area.height);
  g.translate(-area.from, 0);
  const asset = 'assetId' in clip ? draft.assets[clip.assetId] : undefined;
  if (clip.type === 'audio') return paintAudio(g, clip, asset, area);
  if (clip.type !== 'video' && clip.type !== 'image' && clip.type !== 'compound') return true;
  const strip = volumeArea(clip, asset, area.height);
  let ready = paintFilm(g, draft, clip, area, strip ? strip.top - 2 : area.height, dpr);
  if (strip && clip.type === 'video') {
    const top = strip.top - 2, { wave: data, whole } = waveform(asset!, area.settled);
    g.fillStyle = 'rgb(8 36 40 / 0.92)';
    g.fillRect(area.from, top, width, area.height - top);
    if (data) paintWave(g, clip, data, area, top + 1, area.height, false, clip.audio.muted ? 'rgb(255 255 255 / 0.18)' : '#4fb9af');
    if (!whole) ready = false;
    paintFades(g, clip, area, top, area.height);
    paintVolume(g, clip, strip, area);
  }
  return ready;
}

function paintFilm(g: CanvasRenderingContext2D, draft: Draft, clip: Extract<Clip, { type: 'video' | 'image' | 'compound' }>, area: PaintArea, bottom: number, dpr: number): boolean {
  const top = LABEL_H, height = bottom - top;
  const first = pictureAt(draft, clip, 0), size = first?.asset;
  const ratio = clip.type !== 'compound' && size?.width && size.height ? size.width / size.height : draft.canvas.width / draft.canvas.height;
  const tile = Math.max(14, Math.min(260, height * ratio));
  let ready = true;
  const draw = (asset: Asset, ms: number, x: number) => {
    const { image, exact } = thumbnail(asset, ms, height * dpr, area.settled);
    if (!exact) ready = false;
    if (!image) return;
    // 保持比例铺满格子，居中裁掉多余部分
    const scale = Math.max(tile / image.width, height / image.height), sw = tile / scale, sh = height / scale;
    try { g.drawImage(image, (image.width - sw) / 2, (image.height - sh) / 2, sw, sh, x, top, tile + 0.5, height); } catch { ready = false; /* 图片恰被缓存回收，下次重取 */ }
  };
  const still = clip.type === 'image' || (clip.type === 'video' && clip.freezeMs !== null);
  if (still) {
    if (first) for (let x = Math.floor(area.from / tile) * tile; x < area.to; x += tile) draw(first.asset, first.ms, x);
  } else {
    const limit = clip.type === 'video' ? draft.assets[clip.assetId]?.durationMs ?? 0 : clip.source.startMs + clip.source.durationMs;
    for (const t of filmTiles(clip, area.pxPerMs, tile, area.from, area.to, limit)) {
      if (clip.type === 'video') { if (size) draw(size, t.sourceMs, t.x); continue; }
      const inner = pictureAt(draft, { ...clip, speed: { mode: 'constant', rate: 1 }, reversed: false, source: { startMs: 0, durationMs: 1 } }, t.sourceMs);
      if (inner) draw(inner.asset, Math.round(inner.ms / 125) * 125, t.x);
    }
  }
  return ready;
}

/** 波形：每像素取该时间段峰值。centered 上下对称，否则从底部向上 */
function paintWave(g: CanvasRenderingContext2D, clip: TimedClip, wave: Waveform, area: PaintArea, top: number, bottom: number, centered: boolean, color: string): void {
  const { from, to, pxPerMs } = area, mid = (top + bottom) / 2, height = centered ? (bottom - top) / 2 : bottom - top;
  const steady = !clip.keyframes['audio.volume'] && !clip.audio.fadeInMs && !clip.audio.fadeOutMs, fixed = clip.audio.volume;
  const at = (x: number) => (clipToSourceTime(clip, x / pxPerMs) / 1000) * wave.rate;
  const start = Math.floor(from), end = Math.ceil(to), top_: number[] = [];
  let previous = at(start);
  for (let x = start; x < end; x++) {
    const next = at(x + 1), a = Math.max(0, Math.floor(Math.min(previous, next))), b = Math.min(wave.peaks.length, Math.max(a + 1, Math.ceil(Math.max(previous, next))));
    let peak = 0;
    for (let i = a; i < b; i++) if (wave.peaks[i]! > peak) peak = wave.peaks[i]!;
    previous = next;
    const gain = steady ? fixed : evaluateGain({ ...clip, audio: { ...clip.audio, muted: false } }, x / pxPerMs);
    // 开方压缩动态范围，小声部分也看得清
    top_.push(Math.max(0.5, Math.sqrt(Math.min(1, peak * gain)) * height));
  }
  g.fillStyle = color;
  g.beginPath();
  g.moveTo(start, centered ? mid : bottom);
  top_.forEach((v, i) => g.lineTo(start + i + 0.5, (centered ? mid : bottom) - v));
  g.lineTo(end, centered ? mid : bottom);
  if (centered) for (let i = top_.length - 1; i >= 0; i--) g.lineTo(start + i + 0.5, mid + top_[i]!);
  g.closePath();
  g.fill();
}

/** 淡入淡出：压暗被削弱的一角 */
function paintFades(g: CanvasRenderingContext2D, clip: TimedClip, area: PaintArea, top: number, bottom: number): void {
  const width = clip.durationMs * area.pxPerMs, fadeIn = clip.audio.fadeInMs * area.pxPerMs, fadeOut = clip.audio.fadeOutMs * area.pxPerMs;
  g.fillStyle = 'rgb(5 14 24 / 0.55)';
  for (const [edge, inner] of [[0, fadeIn], [width, width - fadeOut]] as const) if (edge !== inner) { g.beginPath(); g.moveTo(edge, top); g.lineTo(inner, top); g.quadraticCurveTo((edge + inner) / 2, top + (bottom - top) * 0.15, edge, bottom); g.closePath(); g.fill(); }
}
function paintVolume(g: CanvasRenderingContext2D, clip: TimedClip, zone: { top: number; bottom: number }, { from, to, pxPerMs }: PaintArea): void {
  const y = (x: number) => volumeLineY(clip, x / pxPerMs, zone);
  g.beginPath();
  if (clip.keyframes['audio.volume']) for (let x = Math.floor(from); x <= to; x += 2) g.lineTo(x, y(x)); else { g.moveTo(from, Math.round(y(0)) + 0.5); g.lineTo(to, Math.round(y(0)) + 0.5); }
  // 深色衬底：压在波形上也看得清
  g.strokeStyle = 'rgb(0 0 0 / 0.45)'; g.lineWidth = 3; g.stroke();
  g.strokeStyle = clip.audio.muted ? 'rgb(255 255 255 / 0.35)' : 'rgb(255 255 255 / 0.9)'; g.lineWidth = 1; g.stroke();
}
function paintAudio(g: CanvasRenderingContext2D, clip: Extract<Clip, { type: 'audio' }>, asset: Asset | undefined, area: PaintArea): boolean {
  const zone = volumeArea(clip, asset, area.height)!, data = asset && waveform(asset, area.settled);
  if (data?.wave) paintWave(g, clip, data.wave, area, zone.top, zone.bottom, true, clip.audio.muted ? 'rgb(255 255 255 / 0.22)' : '#7db9f2');
  paintFades(g, clip, area, LABEL_H, zone.bottom + 2);
  paintVolume(g, clip, zone, area);
  return !data || data.whole;
}
export const volumeLineY = (clip: Clip, localMs: number, zone: { top: number; bottom: number }): number =>
  (isTimedClip(clip) ? zone.bottom - volumeToLevel(evaluateProperty(clip, 'audio.volume', localMs)) * (zone.bottom - zone.top) : zone.bottom);
