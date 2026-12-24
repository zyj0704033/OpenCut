import type { Asset, Clip, Track } from '@opencut/core';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { useShallow } from 'zustand/react/shallow';
import { headTime, currentSequence, editorStore, uiStore, timelineDuration } from '@/store';
import { HEAD_W, PAD, clampHeight, fitZoom, layoutRows, rowHeight, windowFor, zoomRange, type Row } from './geometry.ts';

/** 时间线偏好，保存在浏览器，不进草稿 */
export type Density = 'compact' | 'normal' | 'roomy';
interface Prefs {
  /** 预览轴：鼠标悬停时显示该处画面 */
  previewAxis: boolean;
  /** 全部轨道的高度档位 */
  density: Density;
  /** 单独调过高度的轨道，键为「草稿/轨道」 */
  heights: Record<string, number>;
  /** 新手提示走到第几步；null 为已完成或跳过 */
  coach: number | null;
}
export const prefs = create<Prefs>()(persist((): Prefs => ({ previewAxis: true, density: 'normal', heights: {}, coach: 0 }), { name: 'opencut-timeline', version: 1 }));

// ---------- 轨道高度 ----------

const DENSITY: Record<Density, number> = { compact: 0.76, normal: 1, roomy: 1.5 };
const heightKey = (trackId: string) => `${editorStore.getState().projectId}/${trackId}`;
export const hasOwnHeight = (trackId: string): boolean => heightKey(trackId) in prefs.getState().heights;
export function heightOf(track: Pick<Track, 'id' | 'type' | 'main'>): number {
  const { heights, density } = prefs.getState();
  return clampHeight(track, heights[heightKey(track.id)] ?? rowHeight(track) * DENSITY[density]);
}
/** height 为 null 时恢复档位高度 */
export function setHeight(track: Pick<Track, 'id' | 'type' | 'main'>, height: number | null): void {
  const key = heightKey(track.id), { [key]: _old, ...rest } = prefs.getState().heights;
  // 只保留最近调过的一批，避免随草稿数量无限增长
  prefs.setState({ heights: Object.fromEntries([...Object.entries(rest).slice(-300), ...(height === null ? [] : [[key, clampHeight(track, height)]])]) });
}
/** 换档位时，当前草稿里单独调过的高度一并恢复 */
export function setDensity(density: Density): void {
  const prefix = heightKey('');
  prefs.setState((s) => ({ density, heights: Object.fromEntries(Object.entries(s.heights).filter(([k]) => !k.startsWith(prefix))) }));
}
export const rowsOf = (tracks: readonly Track[]): Row[] => layoutRows(tracks, heightOf);

export interface GhostItem { clip: Clip; height: number; /** 相对指针所抓片段左上角 */ dx: number; dy: number }
/** 拖动进行中的界面状态。rows 冻结为拖动前的轨道，预览造成的轨道增减不会让落点来回跳 */
export interface DragView {
  kind: 'move' | 'drop' | 'trim';
  rows: readonly Track[];
  /** 正在移动或即将加入的片段 */
  ids: ReadonlySet<string>;
  /** 磁吸主轨裁左边缘时，其他片段留在原位，被裁片段按此起点显示 */
  pinned: ReadonlyMap<string, number> | null;
  /** 新建轨道的插入线，相对轨道区顶部 */
  insertY: number | null;
  /** 跟手的浮动片段是否显示；落点就在指针所在轨道时，片段本身已经跟手，不再重复显示 */
  floating: boolean;
  /** 资源将直接作用到的片段 */
  targetClipId: string | null;
}
/** 正在拖动轨道头换位 */
export interface TrackDrag { id: string; /** 被拖轨道跟手的偏移 */ dy: number; /** 其他轨道让位的偏移 */ offsets: ReadonlyMap<string, number> }
export interface ViewState {
  tool: 'select' | 'blade';
  /** 横向渲染窗口（内容像素，0 点为时间线起点左侧留白处） */
  from: number;
  to: number;
  viewWidth: number;
  drag: DragView | null;
  trackDrag: TrackDrag | null;
  /** 片段位置变化时使用过渡动画（主轨让位） */
  animate: boolean;
  snapMs: number | null;
  marquee: { left: number; top: number; width: number; height: number } | null;
}
export const view = create<ViewState>(() => ({ tool: 'select', from: 0, to: 1920, viewWidth: 1200, drag: null, trackDrag: null, animate: false, snapMs: null, marquee: null }));
export const setView = view.setState;

/** 每帧都变的内容单独存放，避免牵动整条时间线重绘 */
export const ghost = create<{ items: GhostItem[]; x: number; y: number }>(() => ({ items: [], x: 0, y: 0 }));

export type Bubble =
  | { kind: 'scrub'; clientX: number; timeMs: number }
  | { kind: 'info'; clientX: number; title: string; detail?: string; frame?: { asset: Asset; ms: number }; warn?: boolean };
export const bubble = create<{ value: Bubble | null }>(() => ({ value: null }));
export const setBubble = (value: Bubble | null): void => { if (value || bubble.getState().value) bubble.setState({ value }); };

/** 时间线的 DOM 节点，供坐标换算与滚动 */
export const dom: { scroll: HTMLDivElement | null; tracks: HTMLDivElement | null; /** 滚动区在窗口中的位置，尺寸变化时更新，避免每帧强制布局 */ area: { left: number; right: number; top: number } } = { scroll: null, tracks: null, area: { left: 0, right: 0, top: 0 } };

export const pxPerMs = (): number => uiStore.getState().pxPerSecond / 1000;
export const timeToX = (ms: number): number => PAD + ms * pxPerMs();
/** 指针位置对应的时刻，可能为负 */
export function timeAt(clientX: number): number {
  const s = dom.scroll!;
  return (clientX - s.getBoundingClientRect().left - HEAD_W + s.scrollLeft - PAD) / pxPerMs();
}
export const yAt = (clientY: number): number => clientY - dom.tracks!.getBoundingClientRect().top;

// ---------- 滚动与缩放 ----------

/** 缩放后要落到的滚动位置，由时间线在布局完成后应用 */
export const pending: { scrollLeft: number | null } = { scrollLeft: null };
const laneWidth = () => view.getState().viewWidth - HEAD_W;

export function syncWindow(scrollLeft = dom.scroll?.scrollLeft ?? 0): void {
  const { from, to } = windowFor(scrollLeft, view.getState().viewWidth), old = view.getState();
  if (from !== old.from || to !== old.to) setView({ from, to });
}
/** 以某时刻为锚点缩放：该时刻在屏幕上的位置不变。缺省锚定播放头，播放头不可见时锚定视口中央 */
export function zoomTo(pxPerSecond: number, anchor?: { timeMs: number; clientX: number }): void {
  const durationMs = timelineDuration(), timeMs = headTime(), { min, max } = zoomRange(durationMs, laneWidth());
  const next = Math.min(max, Math.max(min, pxPerSecond)), scroll = dom.scroll;
  if (!scroll) { uiStore.getState().set({ pxPerSecond: next }); return; }
  const old = pxPerMs(), left = pending.scrollLeft ?? scroll.scrollLeft;
  let at = timeMs, x = PAD + timeMs * old - left;
  if (anchor) { at = Math.max(0, anchor.timeMs); x = PAD + at * old - left; }
  else if (x < 0 || x > laneWidth()) { x = laneWidth() / 2; at = Math.max(0, (left + x - PAD) / old); }
  pending.scrollLeft = Math.max(0, PAD + (at * next) / 1000 - x);
  syncWindow(pending.scrollLeft);
  uiStore.getState().set({ pxPerSecond: next });
}
export const zoomBy = (factor: number): void => zoomTo(uiStore.getState().pxPerSecond * factor);
export function zoomFit(): void {
  pending.scrollLeft = 0;
  syncWindow(0);
  uiStore.getState().set({ pxPerSecond: fitZoom(timelineDuration(), laneWidth()) });
  if (dom.scroll) dom.scroll.scrollLeft = 0;
}
/** 滚动到让某时刻可见；已可见则不动 */
export function reveal(ms: number, align: 'nearest' | 'start' = 'nearest'): void {
  const scroll = dom.scroll;
  if (!scroll) return;
  const x = timeToX(ms), width = laneWidth(), left = scroll.scrollLeft;
  if (align === 'nearest' && x >= left + 4 && x <= left + width - 4) return;
  scroll.scrollLeft = align === 'start' ? x - 48 : x < left ? x - width * 0.25 : x - width * 0.75;
}
export const isVisible = (ms: number): boolean => { const x = timeToX(ms) - (dom.scroll?.scrollLeft ?? 0); return x >= 0 && x <= laneWidth(); };

// ---------- 展示用轨道 ----------

/** 拖动期间显示的轨道：结构沿用拖动前，内容取预览结果 */
export function displayTracks(live: readonly Track[], drag: DragView | null): readonly Track[] {
  if (!drag) return live;
  const { pinned } = drag;
  if (pinned) return drag.rows.map((row) => {
    if (!row.clips.some((c) => pinned.has(c.id))) return row;
    const now = live.find((t) => t.id === row.id);
    return { ...row, clips: row.clips.map((c) => { const start = pinned.get(c.id), next = start === undefined ? undefined : now?.clips.find((x) => x.id === c.id); return next ? { ...next, startMs: start! } as Clip : c; }) };
  });
  return drag.rows.map((row) => live.find((t) => t.id === row.id) ?? { ...row, clips: [] });
}
export const committedTracks = (): readonly Track[] => { const s = editorStore.getState(); return currentSequence({ ...s, draft: s.committed }).tracks; };

export const useViewWindow = (): { from: number; to: number } => view(useShallow((s) => ({ from: s.from, to: s.to })));
