import { ROOT, clipBox, contains, hitBox, isVisualClip, isPictureClip, cropFraction, resolveClip, type Box, type Draft, type Point, type Size, type VisualClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { currentSequence, editorStore } from '@/store';
import type { MaskFrame } from '../lib/gesture.ts';

/** 当前画面上的一个可操作元素；now 为此刻显示的样子（代入关键帧与跟随） */
export interface CanvasItem { clip: VisualClip; now: VisualClip; box: Box; locked: boolean }

export function contentSize(draft: Draft, clip: VisualClip): Size {
  if (clip.type === 'text' || clip.type === 'sticker') return services().content.measure(draft, clip);
  const asset = 'assetId' in clip ? draft.assets[clip.assetId] : undefined;
  return asset?.width && asset.height ? { width: asset.width, height: asset.height } : draft.canvas;
}
/** 某时刻画布上的元素，从下到上 */
export function canvasItems(timeMs: number, state = editorStore.getState()): CanvasItem[] {
  if (state.monitor.kind !== 'timeline') return [];
  const out: CanvasItem[] = [];
  for (const track of currentSequence(state).tracks) {
    if (track.type === 'audio' || track.hidden) continue;
    for (const clip of track.clips) {
      if (!isVisualClip(clip) || clip.disabled || !contains(clip, timeMs)) continue;
      const now = resolveClip(state.draft, state.sequenceId, clip, timeMs);
      out.push({ clip, now, box: clipBox(now, state.draft.canvas, contentSize(state.draft, now)), locked: track.locked });
    }
  }
  return out;
}
/** 点中的最上层元素。铺满画布的底层片段最后才轮到 */
export const hitItem = (items: readonly CanvasItem[], p: Point, padding = 0): CanvasItem | undefined =>
  [...items].reverse().find((i) => !i.locked && hitBox(i.box, p, padding));

export function maskFrame(draft: Draft, item: CanvasItem): MaskFrame {
  const { now, box } = item;
  if (!isPictureClip(now)) return { box, width: box.width, height: box.height };
  const { scale, stretchX, stretchY } = now.transform, size = contentSize(draft, now), f = cropFraction(now.crop);
  // 蒙版按拉伸前的画面定义
  const width = box.width / (scale * stretchX), height = box.height / (scale * stretchY);
  return { box, width: width || size.width * f.width, height: height || size.height * f.height };
}
export const isMainClip = (clipId: string): boolean => currentSequence().tracks.some((t) => t.main && t.clips.some((c) => c.id === clipId));
export const isRoot = (): boolean => editorStore.getState().sequenceId === ROOT;
