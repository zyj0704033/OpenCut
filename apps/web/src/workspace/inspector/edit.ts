import { call, clipEnd, getPropertyMeta, keyframesOf, catalog, type Clip, type CommandCall, type RawCall } from '@opencut/core';
import { useEffect, useRef } from 'react';
import { cancelPreview, commitPreview, dispatchAll, editorStore, preview } from '@/store';
import { tidyAll } from '../lib/gesture.ts';
import { timeWithin } from '../player/actions.ts';

type Calls = readonly (CommandCall | RawCall)[];

/** 滑杆类控件的预览与提交：预览每帧最多一次；提交时丢弃尚未执行的预览，避免松手后又冒出旧值 */
export function useLiveEdit<T>(build: (value: T) => Calls, label?: string): { onPreview(v: T): void; onCommit(v: T): void } {
  const state = useRef({ build, label, frame: 0, value: null as { v: T } | null });
  state.current.build = build; state.current.label = label;
  useEffect(() => () => { const s = state.current; if (s.frame) { cancelAnimationFrame(s.frame); s.frame = 0; } if (s.value) { s.value = null; if (editorStore.getState().previewing) cancelPreview(); } }, []);
  return {
    onPreview(v) {
      const s = state.current;
      s.value = { v };
      s.frame ||= requestAnimationFrame(() => { s.frame = 0; if (s.value) preview(s.build(s.value.v)); });
    },
    onCommit(v) {
      const s = state.current;
      if (s.frame) { cancelAnimationFrame(s.frame); s.frame = 0; }
      s.value = null;
      const r = preview(s.build(v));
      if (r.ok) commitPreview(s.label ? { label: s.label } : {}); else { cancelPreview(); dispatchAll(s.build(v)); }
    },
  };
}
/** 对每个片段设置属性；有关键帧的属性写到播放头处 */
export function propertyCalls(clips: readonly Clip[], values: Record<string, number | boolean | string>): CommandCall[] {
  const properties = tidyAll(values);
  const paths = Object.keys(properties);
  if (!clips.some((c) => paths.some((p) => keyframesOf(c, p)))) return [call('set_properties', { clipIds: clips.map((c) => c.id), properties })];
  return clips.map((c) => call('set_properties', { clipIds: [c.id], properties, atMs: timeWithin(c) }));
}
export const setProperties = (clips: readonly Clip[], properties: Record<string, number | boolean | string>, label?: string): void => { dispatchAll(propertyCalls(clips, properties), label ? { label } : {}); };

export const insideClip = (clip: Clip, timeMs: number): boolean => timeMs >= clip.startMs && timeMs <= clipEnd(clip);
export const frameAt = (clip: Clip, path: string, timeMs: number, fps: number) => keyframesOf(clip, path)?.find((k) => Math.abs(k.timeMs - (timeMs - clip.startMs)) < 500 / fps);
/** 重置：清除关键帧并恢复默认 */
export const resetProperties = (clips: readonly Clip[], paths: readonly string[], label = '重置'): void => {
  dispatchAll([call('set_properties', { clipIds: clips.map((c) => c.id), properties: Object.fromEntries(paths.map((p) => [p, getPropertyMeta(clips[0]!, p, catalog)!.default])) })], { label });
};
