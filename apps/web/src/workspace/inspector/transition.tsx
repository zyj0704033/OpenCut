import { call, catalog, clipEnd, findClip, isPictureClip, transitionWindow, type PictureClip } from '@opencut/core';
import { CopyCheck, Play, Replace, Trash2 } from 'lucide-react';
import { dispatch, useEditor } from '@/store';
import { Button, IconButton, Section, Switch, toast } from '@/ui';
import { playRange } from '../player/play-range.ts';
import { ResourceThumb } from './resource-grid.tsx';
import { ResourcePicker } from './effects.tsx';
import { ParamRows, Row, ValueRow } from './rows.tsx';
import css from './inspector.module.css';

export function TransitionInspector({ clipId }: { clipId: string }) {
  const draft = useEditor((s) => s.draft), location = findClip(draft, clipId), clip = location?.clip;
  if (!location || !clip || !isPictureClip(clip) || !clip.transition) return null;
  const { transition } = clip, next = location.track.clips[location.index + 1] as PictureClip | undefined, resource = catalog.getOf('transition', transition.resourceId);
  const limit = Math.min(clip.durationMs, next?.durationMs ?? clip.durationMs);
  const sound = [clip, next].some((c) => c?.type === 'video' && !c.audioDetached && c.freezeMs === null && draft.assets[c.assetId]?.hasAudio);
  const play = () => { const w = transitionWindow(clip, next); if (w) void playRange(w.startMs - 400, w.endMs + 400); };
  const replace = (resourceId: string) => { if (dispatch('add_transition', { clipIds: [clipId], resourceId, durationMs: transition.durationMs }, { label: `转场：${catalog.get(resourceId)!.name}` }).ok) void playRange(clipEnd(clip) - transition.durationMs / 2 - 300, clipEnd(clip) + transition.durationMs / 2 + 300); };
  const applyAll = () => { const r = dispatch('add_transition', { all: true, resourceId: transition.resourceId, durationMs: transition.durationMs, params: transition.params }, { label: '转场应用到全部' }); if (r.ok) toast.success(`已应用到 ${r.result.transitions.length} 处衔接`); };
  return (
    <Section title="转场参数">
      <div className={css.card}>
        <span className={css.cardThumb}>{resource && <ResourceThumb resource={resource} play />}</span>
        <span className={css.cardText}><b>{resource?.name}</b><small title={resource?.description}>{resource?.description}</small></span>
        <IconButton icon={Play} label="播放预览" onClick={play} />
        <ResourcePicker kind="transition" activeId={transition.resourceId} onPick={replace}>{(open) => <IconButton icon={Replace} label="替换转场" onClick={open} />}</ResourcePicker>
      </div>
      <ValueRow label="时长" value={transition.durationMs} min={100} max={Math.max(200, Math.min(5000, limit))} step={100} origin={Math.min(resource?.defaultDurationMs ?? 600, limit)} display="ms" calls={(v) => [call('update_transition', { clipId, durationMs: Math.max(1, Math.round(v)) })]} historyLabel="转场时长" />
      <ParamRows defs={resource?.params} params={transition.params} calls={(params) => [call('update_transition', { clipId, params })]} />
      {sound && <Row label="原声淡化" title="两段原声在转场期间交叉过渡，避免声音突然切断"><span className={css.note}>声音随转场过渡</span><span className={css.spacer} /><Switch label="原声淡化" checked={transition.audioCrossfade} onChange={(audioCrossfade) => dispatch('update_transition', { clipId, audioCrossfade }, { label: audioCrossfade ? '开启原声淡化' : '关闭原声淡化' })} /></Row>}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 8, marginTop: 4 }}><Button block icon={CopyCheck} onClick={applyAll}>应用到全部</Button><Button icon={Trash2} variant="danger" onClick={() => dispatch('remove_transitions', { clipIds: [clipId] })}>删除</Button></div>
    </Section>
  );
}
