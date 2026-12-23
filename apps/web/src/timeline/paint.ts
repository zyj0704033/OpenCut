import { clipToSourceTime, evaluateGain, evaluateProperty, isTimedClip, type Asset, type Clip, type Draft, type TimedClip } from '@opencut/core';
import type { Waveform } from '@/contracts';
import { LABEL_H, WAVE_H, filmTiles, volumeToLevel } from './geometry.ts';
import { pictureAt, thumbnail, waveform } from './media.ts';

export interface PaintArea { /** 片段内可见范围，像素 */ from: number; to: number; height: number; pxPerMs: number; /** 正在缩放时只用现成缩略图，停下再补 */ settled: boolean }

/** 视频片段是否显示自带声音的波形 */
export const showsWave = (clip: Clip, asset: Asset | undefined): boolean => clip.type === 'video' && !clip.audioDetached && clip.freezeMs === null && Boolean(asset?.hasAudio);
/** 音频片段波形区的上下边界 */
export const audioArea = (height: number): { top: number; bottom: number } => ({ top: LABEL_H + 1, bottom: height - 2 });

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
  const wave = showsWave(clip, asset);
  let ready = paintFilm(g, draft, clip, area, area.height - (wave ? WAVE_H : 0), dpr);
  if (wave && clip.type === 'video') {
    const top = area.height - WAVE_H, data = waveform(asset!, area.settled);
    g.fillStyle = 'rgb(8 36 40 / 0.92)';
    g.fillRect(area.from, top, width, WAVE_H);
    if (data) paintWave(g, clip, data, area, top + 1, area.height, false, clip.audio.muted ? 'rgb(255 255 255 / 0.18)' : '#5fd0c5'); else ready = false;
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

function paintAudio(g: CanvasRenderingContext2D, clip: Extract<Clip, { type: 'audio' }>, asset: Asset | undefined, area: PaintArea): boolean {
  const { from, to, height, pxPerMs } = area, { top, bottom } = audioArea(height), data = asset && waveform(asset, area.settled);
  if (data) paintWave(g, clip, data, area, top, bottom, true, clip.audio.muted ? 'rgb(255 255 255 / 0.22)' : '#7db9f2');
  const width = clip.durationMs * pxPerMs, fadeIn = clip.audio.fadeInMs * pxPerMs, fadeOut = clip.audio.fadeOutMs * pxPerMs;
  // 淡入淡出：压暗被削弱的一角
  g.fillStyle = 'rgb(5 14 24 / 0.55)';
  for (const [edge, inner] of [[0, fadeIn], [width, width - fadeOut]] as const) if (edge !== inner) { g.beginPath(); g.moveTo(edge, LABEL_H); g.lineTo(inner, LABEL_H); g.quadraticCurveTo((edge + inner) / 2, LABEL_H + (bottom - LABEL_H) * 0.15, edge, bottom + 2); g.closePath(); g.fill(); }
  // 音量线
  g.strokeStyle = clip.audio.muted ? 'rgb(255 255 255 / 0.3)' : 'rgb(255 255 255 / 0.85)'; g.lineWidth = 1;
  g.beginPath();
  const y = (x: number) => volumeLineY(clip, x / pxPerMs, height);
  if (clip.keyframes['audio.volume']) for (let x = Math.floor(from); x <= to; x += 2) g.lineTo(x, y(x)); else { g.moveTo(from, Math.round(y(0)) + 0.5); g.lineTo(to, Math.round(y(0)) + 0.5); }
  g.stroke();
  return Boolean(data) || !asset;
}
export function volumeLineY(clip: Clip, localMs: number, height: number): number {
  const { top, bottom } = audioArea(height);
  return isTimedClip(clip) ? bottom - volumeToLevel(evaluateProperty(clip, 'audio.volume', localMs)) * (bottom - top) : bottom;
}
