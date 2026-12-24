import { ANIMATION_SLOTS, call, catalog, clipEnd, findClip, replacedAnimations, type AnimationSlot, type Clip, type ResourceOf, type VisualClip } from '@opencut/core';
import { Play } from 'lucide-react';
import { useMemo, useState } from 'react';
import { dispatch, editorStore, useEditor } from '@/store';
import { Empty, IconButton, Section, Segmented } from '@/ui';
import { playRange } from '../player/play-range.ts';
import { ParamRows, ValueRow } from './rows.tsx';
import { ResourceGrid } from './resource-grid.tsx';
import css from './inspector.module.css';

/** 播放该动画所在的时间段 */
function previewSlot(clipId: string, slot: AnimationSlot): void {
  const { draft, sequenceId } = editorStore.getState(), tracks = sequenceId === 'root' ? draft.tracks : draft.compounds[sequenceId]!.tracks;
  const clip = tracks.flatMap((t) => t.clips).find((c) => c.id === clipId) as VisualClip | undefined, ref = clip?.animations[slot];
  if (!clip || !ref) return;
  const end = clipEnd(clip), enter = clip.animations.in?.durationMs ?? 0;
  if (slot === 'in') void playRange(clip.startMs, Math.min(end, clip.startMs + ref.durationMs + 200));
  else if (slot === 'out') void playRange(Math.max(clip.startMs, end - ref.durationMs - 200), end - 1);
  else void playRange(clip.startMs + enter, Math.min(end, clip.startMs + enter + Math.max(1200, ref.durationMs * 2)));
}
export function AnimationTab({ clips }: { clips: readonly Clip[] }) {
  const visual = clips as readonly VisualClip[], first = visual[0]!, ids = clips.map((c) => c.id), target = first.type === 'text' ? 'text' : 'picture';
  const [slot, setSlot] = useState<AnimationSlot>(() => ANIMATION_SLOTS.find((s) => first.animations[s]) ?? 'in');
  const resources = useMemo(() => catalog.list('animation').filter((r) => r.target === target && r.slot === slot), [target, slot]);
  const ref = first.animations[slot], resource = ref ? (catalog.get(ref.resourceId) as ResourceOf<'animation'> | undefined) : undefined, shortest = Math.min(...clips.map((c) => c.durationMs));
  const draft = useEditor((s) => s.draft), place = findClip(draft, first.id);
  if (visual.some((c) => (c.type === 'text') !== (target === 'text'))) return <Empty>文字与画面使用不同的动画<br />请分别选择后设置</Empty>;
  const replaced = place ? replacedAnimations(place.track.clips, place.index) : null;
  const labels: Record<AnimationSlot, string> = { in: '入场', out: '出场', loop: target === 'text' ? '循环' : '组合' };
  const update = (patch: { durationMs?: number; params?: Record<string, never> }) => call('set_animation', { clipIds: ids, slot, resourceId: ref!.resourceId, durationMs: patch.durationMs ?? ref!.durationMs, params: { ...ref!.params, ...patch.params } });
  return (
    <>
      <div className={css.pages}><Segmented label="动画类型" value={slot} options={ANIMATION_SLOTS.map((value) => ({ value, label: `${labels[value]}${first.animations[value] ? ' •' : ''}` }))} onChange={(v) => setSlot(v)} /></div>
      {ref && (
        <Section title={resource?.name ?? '动画'} actions={<IconButton size="s" icon={Play} label="播放预览" onClick={() => previewSlot(first.id, slot)} />}>
          <ValueRow label={slot === 'loop' ? '每次时长' : '动画时长'} value={ref.durationMs} min={100} max={Math.max(200, Math.min(slot === 'loop' ? 10_000 : 5000, shortest))} step={100} origin={Math.min(resource?.defaultDurationMs ?? 500, shortest)} display="ms" calls={(v) => [update({ durationMs: Math.round(v) })]} historyLabel="动画时长" />
          {slot !== 'loop' && replaced?.[slot] && <p className={css.tip}>{slot === 'in' ? '片段开头' : '片段结尾'}有转场，这个动画暂不播放；删除转场后恢复。</p>}
          <ParamRows defs={resource?.params} params={ref.params} calls={(params) => [update({ params: params as Record<string, never> })]} />
        </Section>
      )}
      <div className={css.block}>
        <ResourceGrid key={slot + target} resources={resources} activeId={ref?.resourceId ?? null}
          onPick={(resourceId) => { const r = dispatch('set_animation', { clipIds: ids, slot, resourceId }, { label: `${labels[slot]}动画：${catalog.get(resourceId)!.name}` }); if (r.ok) previewSlot(first.id, slot); }}
          onNone={() => ref && dispatch('set_animation', { clipIds: ids, slot, resourceId: null }, { label: `移除${labels[slot]}动画` })} />
      </div>
    </>
  );
}
