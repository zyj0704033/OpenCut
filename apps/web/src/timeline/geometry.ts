import { clipEnd, clipToSourceTime, frameToMs, sourceToClipTime, trackTypeForClip, type Clip, type ClipType, type TimedClip, type Track, type TrackType } from '@opencut/core';

/** 轨道头宽度、时间 0 点左侧留白、轨道间距、标尺高度（像素） */
export const HEAD_W = 124, PAD = 16, ROW_GAP = 4, RULER_H = 26;
/** 片段标题栏高度 */
export const LABEL_H = 17;

// ---------- 轨道高度 ----------

type RowKind = Pick<Track, 'type' | 'main'>;
const HEIGHTS: Partial<Record<TrackType, number>> = { video: 56, audio: 50 };
export const rowHeight = (track: RowKind): number => (track.main ? 72 : HEIGHTS[track.type] ?? 28);
/** 可调范围。视频轨矮到放不下波形时只显示缩略图 */
export const heightRange = (track: RowKind): [number, number] => (track.type === 'video' ? [38, 220] : track.type === 'audio' ? [32, 180] : [22, 72]);
export const clampHeight = (track: RowKind, height: number): number => { const [min, max] = heightRange(track); return Math.round(Math.min(max, Math.max(min, height))); };
/** 视频片段底部波形条高度，随轨道增高；轨道很矮时为 0 */
export const waveHeight = (height: number): number => (height < 48 ? 0 : Math.min(72, Math.round(height * 0.27)));

// ---------- 轨道布局与落点 ----------

export interface Row { track: Track; /** 在 tracks 数组中的下标（从下往上） */ index: number; top: number; height: number }

/** 自上而下的轨道行。top 相对轨道区顶部 */
export function layoutRows(tracks: readonly Track[], heightOf: (track: Track) => number = rowHeight): Row[] {
  let top = 0;
  return tracks.map((track, index) => ({ track, index })).reverse().map(({ track, index }) => {
    const row = { track, index, top, height: heightOf(track) };
    top += row.height + ROW_GAP;
    return row;
  });
}
export const rowsHeight = (rows: readonly Row[]): number => { const last = rows[rows.length - 1]; return last ? last.top + last.height : 0; };

export type DropTarget =
  | { kind: 'track'; trackId: string; main: boolean }
  /** index 为新轨道在 tracks 数组中的下标 */
  | { kind: 'new'; index: number };

/** 每条可新建轨道的缝隙：y 为其中线，index 为插入下标 */
function gapsFor(rows: readonly Row[], type: TrackType): { y: number; index: number }[] {
  const mainIndex = rows.find((r) => r.track.main)!.index;
  const out: { y: number; index: number }[] = [];
  for (let i = 0; i <= rows.length; i++) {
    const index = rows[i] ? rows[i]!.index + 1 : 0;
    if (type === 'audio' ? index > mainIndex : index <= mainIndex) continue;
    out.push({ index, y: rows[i] ? rows[i]!.top - ROW_GAP / 2 : rowsHeight(rows) + ROW_GAP / 2 });
  }
  return out;
}

/** 缝隙命中范围：缝隙中线上下各这么多像素 */
const GAP_REACH = 6;

/**
 * 指针在 y 处时，某类型内容应落在哪条轨道，或在哪条缝隙新建轨道。
 * 能放的轨道优先；指针在不兼容或锁定的轨道上时取最近的合法位置。
 */
export function resolveDrop(rows: readonly Row[], y: number, type: TrackType): DropTarget {
  const fits = rows.filter((r) => r.track.type === type && !r.track.locked);
  const gaps = gapsFor(rows, type);
  const nearest = <T,>(list: readonly T[], distance: (x: T) => number) => list.reduce<{ item: T; d: number } | null>((best, item) => { const d = distance(item); return best && best.d <= d ? best : { item, d }; }, null);
  const gap = nearest(gaps, (g) => Math.abs(g.y - y));
  const row = nearest(fits, (r) => Math.max(0, r.top - y, y - r.top - r.height));
  const asNew = (): DropTarget => ({ kind: 'new', index: gap!.item.index });
  const height = rowsHeight(rows);
  if (gap && gap.d <= GAP_REACH) return asNew();
  // 拖到所有轨道之外：上方新建画面轨，下方新建音频轨
  if (gap && ((y < 0 && gap.item.y <= 0) || (y > height && gap.item.y >= height))) return asNew();
  if (row && (!gap || row.d <= gap.d + 12)) return { kind: 'track', trackId: row.item.track.id, main: row.item.track.main };
  return gap ? asNew() : { kind: 'track', trackId: rows.find((r) => r.track.main)!.track.id, main: true };
}
export const dropType = (type: ClipType): TrackType => trackTypeForClip(type);

export const rowAt = (rows: readonly Row[], y: number): Row | undefined => rows.find((r) => y >= r.top && y < r.top + r.height);

/** 新轨道不在冻结的布局里时，应在哪条线上提示插入位置：找它下方最近的已有轨道 */
export function insertionY(rows: readonly Row[], tracks: readonly Track[], trackId: string): number {
  for (let i = tracks.findIndex((t) => t.id === trackId) - 1; i >= 0; i--) {
    const row = rows.find((r) => r.track.id === tracks[i]!.id);
    if (row) return row.top - ROW_GAP / 2;
  }
  return rowsHeight(rows) + ROW_GAP / 2;
}

/** 磁吸主轨上按指针位置决定插到第几段。用拖动前的布局判断，预览让位时不会来回跳 */
export function magnetIndex(clips: readonly Clip[], moving: ReadonlySet<string>, pointerMs: number): number {
  let index = 0;
  for (const c of clips) if (!moving.has(c.id) && c.startMs + c.durationMs / 2 <= pointerMs) index++;
  return index;
}

export interface Reorder { /** move_track 的目标下标 */ index: number; /** 每条轨道为让位应偏移的像素；被拖轨道为其最终落点的偏移 */ offsets: ReadonlyMap<string, number> }
/** 拖动轨道头 dy 像素后的次序。音频轨只在主轨下方、其余只在主轨上方换位 */
export function reorderTracks(rows: readonly Row[], trackId: string, dy: number): Reorder {
  const row = rows.find((r) => r.track.id === trackId)!, audio = row.track.type === 'audio';
  const group = rows.filter((r) => !r.track.main && (r.track.type === 'audio') === audio), others = group.filter((r) => r !== row), first = rows.indexOf(group[0]!);
  // 前沿越过邻居中线才换位
  const position = others.filter((r) => r.top + r.height / 2 < (r.top < row.top ? row.top : row.top + row.height) + dy).length;
  const next = [...others.slice(0, position), row, ...others.slice(position)], offsets = new Map<string, number>();
  let top = rows[first]!.top;
  for (const r of next) { if (r.top !== top) offsets.set(r.track.id, top - r.top); top += r.height + ROW_GAP; }
  return { index: rows.length - 1 - (first + position), offsets };
}

// ---------- 可见范围 ----------

/** 按开始时间有序的片段中，与 [fromMs, toMs] 相交的部分 */
export function visibleClips(clips: readonly Clip[], fromMs: number, toMs: number): readonly Clip[] {
  let lo = 0, hi = clips.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (clipEnd(clips[mid]!) < fromMs) lo = mid + 1; else hi = mid; }
  let end = lo;
  while (end < clips.length && clips[end]!.startMs <= toMs) end++;
  return lo === 0 && end === clips.length ? clips : clips.slice(lo, end);
}
/** 渲染窗口：比视口多出一截并量化，滚动时大多数帧不必重新渲染 */
export function windowFor(scrollLeft: number, viewWidth: number): { from: number; to: number } {
  const step = 640, margin = 480;
  return { from: Math.floor((scrollLeft - margin) / step) * step, to: Math.ceil((scrollLeft + viewWidth + margin) / step) * step };
}

// ---------- 缩放 ----------

/** 每秒像素的上下限。上限约为每帧几十像素，同时不超过浏览器允许的元素宽度 */
export function zoomRange(durationMs: number, viewWidth: number): { min: number; max: number } {
  const seconds = Math.max(1, durationMs / 1000);
  return { min: Math.min(12, Math.max(0.05, (viewWidth * 0.5) / seconds)), max: Math.max(100, Math.min(2400, 24_000_000 / (seconds + 60))) };
}
/** 让全部内容铺满视口的缩放 */
export function fitZoom(durationMs: number, viewWidth: number): number {
  const { min, max } = zoomRange(durationMs, viewWidth);
  return durationMs ? Math.min(max, Math.max(min, ((viewWidth - PAD * 2 - 24) * 1000) / durationMs)) : 60;
}

// ---------- 标尺 ----------

export interface RulerScale { /** 相邻文字刻度的间隔 */ major: number; /** 大刻度之间的小格数 */ parts: number; unit: 'frame' | 'ms' }
const SECONDS: [number, number][] = [[1, 10], [2, 10], [5, 5], [10, 10], [15, 5], [30, 10], [60, 6], [120, 6], [300, 5], [600, 10], [1800, 6], [3600, 6], [7200, 6]];
export function rulerScale(pxPerMs: number, fps: number): RulerScale {
  const minimum = 88, frameMs = 1000 / fps, nominal = Math.round(fps);
  for (const frames of [1, 2, 5, 10, 15]) if (frames < nominal && nominal % frames === 0 && frames * frameMs * pxPerMs >= minimum) return { unit: 'frame', major: frames, parts: frames === 1 ? 1 : frames };
  for (const [s, parts] of SECONDS) if (s * 1000 * pxPerMs >= minimum) return { unit: 'ms', major: s * 1000, parts: (s * 1000 * pxPerMs) / parts >= 6 ? parts : 1 };
  return { unit: 'ms', major: 14_400_000, parts: 4 };
}
export const tickMs = (scale: RulerScale, i: number, fps: number): number => (scale.unit === 'frame' ? frameToMs(i * scale.major, fps) : i * scale.major);
export function tickLabel(scale: RulerScale, i: number, fps: number): string {
  if (scale.unit === 'frame') { const frame = i * scale.major, nominal = Math.round(fps); if (frame % nominal) return `${frame % nominal}f`; return clock(frame / nominal); }
  return clock((i * scale.major) / 1000);
}
function clock(total: number): string {
  const p = (n: number) => String(n).padStart(2, '0'), h = Math.floor(total / 3600);
  return `${h ? `${p(h)}:` : ''}${p(Math.floor(total / 60) % 60)}:${p(Math.floor(total) % 60)}`;
}
/** 片段标题、提示气泡里的时长：1.5s、01:02.3 */
export function shortDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  if (s < 60) return `${(Math.round(s * 10) / 10).toFixed(1)}s`;
  const rest = Math.floor(s % 60);
  return s < 3600 ? `${Math.floor(s / 60)}:${String(rest).padStart(2, '0')}` : `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

/** 拖动提示中的变化量：一秒以内用帧数，便于逐帧对准 */
export function signedDuration(ms: number, fps: number): string {
  const frames = Math.round((Math.abs(ms) * fps) / 1000), sign = ms < 0 && frames ? '-' : '+';
  return frames < Math.round(fps) ? `${sign}${frames} 帧` : `${sign}${shortDuration(Math.abs(ms))}`;
}

// ---------- 音量线 ----------

const UNITY = 0.68;
/** 增益 ↔ 音量线高度（0 底部静音，1 顶部 +20dB），原声位于 0.68 处 */
export const volumeToLevel = (gain: number): number => (gain <= 1 ? Math.sqrt(Math.max(0, gain)) * UNITY : Math.min(1, UNITY + Math.log10(gain) * (1 - UNITY)));
export const levelToVolume = (level: number): number => (level <= 0.02 ? 0 : level <= UNITY ? (level / UNITY) ** 2 : 10 ** ((Math.min(1, level) - UNITY) / (1 - UNITY)));

// ---------- 缩略图条 ----------

export interface FilmTile { /** 相对片段左缘的像素位置 */ x: number; width: number; sourceMs: number }
/** 取帧时刻量化到的步长：缩放、裁剪时能反复命中同一批缩略图 */
export const filmStep = (tileMs: number): number => (tileMs <= 125 ? Math.max(20, Math.round(tileMs)) : 125 * 2 ** Math.floor(Math.log2(tileMs / 125)));
/** 片段内 [fromPx, toPx] 需要的缩略图。格子锚定在素材时间上，裁剪左边缘时画面留在原位 */
export function filmTiles(clip: Pick<TimedClip, 'source' | 'speed' | 'reversed'>, pxPerMs: number, tileWidth: number, fromPx: number, toPx: number, assetMs: number): FilmTile[] {
  const anchor = sourceToClipTime(clip, 0) * pxPerMs, offset = ((anchor % tileWidth) + tileWidth) % tileWidth - tileWidth;
  const tileMs = Math.abs(clipToSourceTime(clip, tileWidth / pxPerMs) - clipToSourceTime(clip, 0)), step = filmStep(tileMs);
  const out: FilmTile[] = [];
  const last = Math.max(0, assetMs - 34), first = clip.source.startMs, end = Math.min(last, first + clip.source.durationMs);
  for (let i = Math.max(0, Math.floor((fromPx - offset) / tileWidth)); ; i++) {
    const x = offset + i * tileWidth;
    if (x >= toPx) return out;
    const raw = clipToSourceTime(clip, Math.max(0, x) / pxPerMs);
    out.push({ x, width: tileWidth, sourceMs: Math.min(last, Math.max(0, Math.round(Math.min(end, Math.max(first, raw)) / step) * step)) });
  }
}
