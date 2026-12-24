import { call, maskTarget, ownMask, ownTransform, resolveClip, targetOnCanvas, type Clip, type CommandCall, type Mask, type PictureClip, type TextClip, type Transform, type VisualClip } from '@opencut/core';
import { currentSequence, editorStore, uiStore } from '@/store';
import { tidyAll } from './gesture.ts';

/**
 * 画布上的编辑都按「看到的位置」计算，写入草稿时换算成片段自身的属性：
 * 没有跟随目标时两者相同；跟随目标时，自身位置是目标处于绑定时位置的摆放。
 */
const pick = <T extends object>(from: T, keys: Iterable<string>, prefix: string): Record<string, number> =>
  tidyAll(Object.fromEntries([...keys].map((k) => [`${prefix}.${k}`, from[k as keyof T] as number])));
/** 位移与缩放、旋转互相影响，跟随时一起写回 */
const linked = (patch: object, follows: boolean): Set<string> => new Set([...Object.keys(patch), ...(follows && ('x' in patch || 'y' in patch) ? ['x', 'y'] : [])]);

/** 片段此刻显示出来的样子 */
export function shownClip<C extends VisualClip>(clip: C, timeMs: number): C {
  const { committed, sequenceId } = editorStore.getState();
  return resolveClip(committed, sequenceId, clip, timeMs);
}
/** 把画面上的变换（只给出要改的项）写入片段 */
export function transformCall(clip: VisualClip, patch: Partial<Transform>, atMs: number): CommandCall {
  const { committed, sequenceId } = editorStore.getState(), next = { ...shownClip(clip, atMs).transform, ...patch };
  const target = clip.follow && targetOnCanvas(committed, sequenceId, clip.follow, atMs, clip.id);
  const own = target ? ownTransform(next, clip.follow!, target, committed.canvas) : next;
  return call('set_properties', { clipIds: [clip.id], atMs, properties: pick(own, linked(patch, Boolean(target)), 'transform') });
}
/** 开着「应用整组」时，与这条字幕同一批的其他字幕 */
export function captionPeers(clip: Clip): TextClip[] {
  const groupId = clip.type === 'text' ? clip.caption?.groupId : undefined;
  if (!groupId || !uiStore.getState().captionSync) return [];
  return currentSequence().tracks.filter((t) => t.type === 'text' && !t.locked).flatMap((t) => t.clips.filter((c): c is TextClip => c.type === 'text' && c.id !== clip.id && c.caption?.groupId === groupId));
}
/** 同 transformCall，字幕连同整组一起摆放，避免播放时字幕忽上忽下 */
export function transformCalls(clip: VisualClip, patch: Partial<Transform>, atMs: number): CommandCall[] {
  const mine = transformCall(clip, patch, atMs), peers = captionPeers(clip);
  return peers.length ? [mine, call('set_properties', { clipIds: peers.map((c) => c.id), properties: pick(patch as Transform, Object.keys(patch), 'transform') })] : [mine];
}
/** 把画面上的蒙版位置写入片段。shown 为 shownClip 的结果 */
export function maskCall(clip: PictureClip, shown: PictureClip, maskId: string, patch: Partial<Record<keyof Mask, number>>, atMs: number): CommandCall {
  const { committed, sequenceId } = editorStore.getState(), mask = shown.masks.find((m) => m.id === maskId)!, next = { ...mask, ...patch } as Mask;
  const at = mask.follow && maskTarget(committed, sequenceId, shown, mask.follow, atMs);
  const own = at ? ownMask(next, mask.follow!, at.now, at.frame) : next;
  return call('set_properties', { clipIds: [clip.id], atMs, properties: pick(own, linked(patch, Boolean(at)), `masks.${maskId}`) });
}
