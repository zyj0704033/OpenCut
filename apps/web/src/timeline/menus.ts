import { call, isPictureClip, type Clip, type EASING_NAMES } from '@opencut/core';
import { Blend, Check, Diamond, Replace, Trash2 } from 'lucide-react';
import { currentSequence, dispatch, dispatchAll, uiStore, type KeyframeRef } from '@/store';
import type { MenuItem } from '@/ui';

export function transitionMenu(clipId: string): MenuItem[] {
  const track = currentSequence().tracks.find((t) => t.clips.some((c) => c.id === clipId)), clip = track?.clips.find((c) => c.id === clipId);
  if (!clip || !isPictureClip(clip) || !clip.transition) return [];
  const { resourceId, durationMs, params } = clip.transition;
  return [
    { label: '更换转场…', icon: Replace, onSelect: () => uiStore.getState().set({ leftPanel: 'transition' }) },
    { label: '应用到主轨全部衔接处', icon: Blend, onSelect: () => { dispatch('add_transition', { all: true, resourceId, durationMs, params }, { label: '转场应用到全部' }); } },
    { type: 'separator' },
    { label: '删除转场', icon: Trash2, danger: true, disabled: track!.locked, onSelect: () => { dispatch('remove_transitions', { clipIds: [clipId] }); } },
    { label: '删除主轨全部转场', onSelect: () => { dispatch('remove_transitions', { all: true }); } },
  ];
}

const EASINGS: [(typeof EASING_NAMES)[number], string][] = [['linear', '匀速'], ['easeIn', '缓入'], ['easeOut', '缓出'], ['easeInOut', '缓入缓出'], ['hold', '保持不变'], ['backOut', '回弹'], ['bounceOut', '弹跳'], ['elasticOut', '弹性']];
export function keyframeMenu(clip: Clip, keys: readonly KeyframeRef[]): MenuItem[] {
  const current = keys.map((k) => clip.keyframes[k.path]?.find((f) => f.timeMs === k.timeMs)?.easing), same = current.every((e) => e === current[0]) ? current[0] : undefined;
  return [
    { type: 'title', label: '到下一关键帧的变化方式' },
    ...EASINGS.map(([easing, label]): MenuItem => ({ label, icon: same === easing ? Check : Diamond, checked: same === easing, onSelect: () => { dispatch('update_keyframes', { clipId: clip.id, keyframes: keys.map((k) => ({ path: k.path, timeMs: k.timeMs, easing })) }, { label: '关键帧缓动' }); } })),
    { type: 'separator' },
    { label: '删除关键帧', icon: Trash2, danger: true, onSelect: () => { dispatchAll(keys.map((k) => call('remove_keyframes', k)), { label: '删除关键帧' }); } },
    { label: '清空片段全部关键帧', onSelect: () => { dispatch('remove_keyframes', { clipId: clip.id }); } },
  ];
}
