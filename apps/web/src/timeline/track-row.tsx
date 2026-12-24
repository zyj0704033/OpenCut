import { catalog, clipEnd, isPictureClip, type Clip, type Track } from '@opencut/core';
import { Blend } from 'lucide-react';
import { memo } from 'react';
import { ClipView } from './clip-view.tsx';
import { EmptyLane } from './empty.tsx';
import { LABEL_H, PAD, visibleClips } from './geometry.ts';
import { TrackHead } from './track-head.tsx';
import type { DragView } from './view.ts';
import css from './timeline.module.css';

export interface TrackRowProps { track: Track; height: number; /** 换位拖动中的纵向偏移 */ shift: number; lifted: boolean; px: number; from: number; to: number; laneWidth: number; selected: ReadonlySet<string>; transition: string | null; drag: DragView | null; empty: boolean }

export const TrackRow = memo(function TrackRow({ track, height, shift, lifted, px, from, to, laneWidth, selected, transition, drag, empty }: TrackRowProps) {
  const clips = visibleClips(track.clips, (from - PAD) / px, (to - PAD) / px);
  const stateOf = (id: string) => (drag?.targetClipId === id ? 'target' as const : !drag?.ids.has(id) ? undefined : drag.kind === 'drop' ? 'new' as const : drag.kind === 'move' && drag.floating ? 'slot' as const : undefined);
  return (
    <div className={css.row} style={{ height, top: shift || undefined }} data-row={track.id} data-lifted={lifted || undefined} data-locked={track.locked || undefined} data-hidden={track.hidden || undefined} data-main={track.main || undefined}>
      <TrackHead track={track} height={height} />
      <div className={css.lane} data-track={track.id} data-type={track.type} style={{ width: laneWidth }}>
        {empty && track.main && <EmptyLane />}
        {clips.map((clip) => {
          const left = PAD + clip.startMs * px, width = Math.max(2, clip.durationMs * px - 1);
          return <ClipView key={clip.id} clip={clip} px={px} height={height} selected={selected.has(clip.id)} locked={track.locked} state={stateOf(clip.id)} from={Math.max(0, from - left)} to={Math.max(1, Math.min(width, to - left))} />;
        })}
        {track.type === 'video' && clips.map((clip) => (isPictureClip(clip) && clip.transition ? <TransitionView key={clip.transition.id} clip={clip} px={px} height={height} selected={transition === clip.id} locked={track.locked} /> : null))}
      </div>
    </div>
  );
});

const TransitionView = memo(function TransitionView({ clip, px, height, selected, locked }: { clip: Extract<Clip, { type: 'video' | 'image' | 'compound' }>; px: number; height: number; selected: boolean; locked: boolean }) {
  const { transition } = clip, exact = transition!.durationMs * px, width = Math.max(18, exact), name = catalog.get(transition!.resourceId)?.name ?? '转场';
  return (
    <div className={css.transition} data-transition={clip.id} data-selected={selected || undefined} role="button" aria-label={`转场 ${name}`} title={name}
      style={{ left: PAD + clipEnd(clip) * px - width / 2, width, top: LABEL_H + 3, height: height - LABEL_H - 6 }}>
      <Blend size={13} />{width > 62 && <span>{name}</span>}
      {!locked && exact > 14 && <><i data-part="transitionStart" /><i data-part="transitionEnd" /></>}
    </div>
  );
});
