import { ROOT, TRACK_LABELS, type Track } from '@opencut/core';
import { AudioLines, ChevronDown, ChevronUp, Eye, EyeOff, Film, ImagePlus, Layers2, Lock, LockOpen, PenLine, SlidersHorizontal, Smile, Sparkles, SquareMousePointer, SunMedium, Trash2, Type, Volume2, VolumeX, type LucideIcon } from 'lucide-react';
import { memo } from 'react';
import { getAction, runAction } from '@/app/registry.ts';
import { confirmDialog, openContextMenu, promptDialog, type MenuItem } from '@/ui';
import { currentSequence, dispatch, selectClips, useEditor } from '@/store';
import { onHeadPointerDown } from './controller.ts';
import { hasOwnHeight, prefs, setDensity, setHeight, type Density } from './view.ts';
import css from './timeline.module.css';

const ICONS: Record<Track['type'], LucideIcon> = { video: Layers2, audio: AudioLines, text: Type, sticker: Smile, effect: Sparkles, filter: SunMedium, adjustment: SlidersHorizontal };
export const trackLabel = (t: Track): string => t.name || (t.main ? '主轨' : t.type === 'video' ? '画中画' : TRACK_LABELS[t.type]);

const DENSITIES: [Density, string][] = [['compact', '紧凑'], ['normal', '标准'], ['roomy', '宽松']];
export function trackMenu(track: Track): MenuItem[] {
  const { tracks } = currentSequence(), index = tracks.findIndex((t) => t.id === track.id), main = tracks.findIndex((t) => t.main);
  const reachable = (i: number) => i >= 0 && i < tracks.length && !tracks[i]!.main && (track.type === 'audio') === (i < main);
  const rename = async () => { const name = await promptDialog('重命名轨道', trackLabel(track)); if (name) dispatch('update_track', { trackId: track.id, name }); };
  const remove = async () => { if (!track.clips.length || await confirmDialog({ title: '删除轨道', message: `轨道「${trackLabel(track)}」上的 ${track.clips.length} 个片段会一起删除。`, confirm: '删除', danger: true })) dispatch('remove_track', { trackId: track.id }); };
  return [
    { label: '选中轨道全部片段', icon: SquareMousePointer, disabled: !track.clips.length || track.locked, onSelect: () => selectClips(track.clips.map((c) => c.id)) },
    { label: '重命名…', icon: PenLine, onSelect: () => void rename() },
    ...(track.main ? [] : [
      { type: 'separator' as const },
      { label: '上移一层', icon: ChevronUp, disabled: track.locked || !reachable(index + 1), onSelect: () => { dispatch('move_track', { trackId: track.id, index: index + 1 }); } },
      { label: '下移一层', icon: ChevronDown, disabled: track.locked || !reachable(index - 1), onSelect: () => { dispatch('move_track', { trackId: track.id, index: index - 1 }); } },
    ]),
    { type: 'separator' },
    { type: 'title', label: '轨道高度' },
    ...DENSITIES.map(([density, label]): MenuItem => ({ label, checked: prefs.getState().density === density && !hasOwnHeight(track.id), onSelect: () => setDensity(density) })),
    ...(track.main ? [] : [
      { type: 'separator' as const },
      { label: '删除轨道', icon: Trash2, danger: true, disabled: track.locked, onSelect: () => void remove() },
    ]),
  ];
}

export const TrackHead = memo(function TrackHead({ track, height }: { track: Track; height: number }) {
  const Icon = track.main ? Film : ICONS[track.type], label = trackLabel(track);
  const toggle = (key: 'locked' | 'hidden' | 'muted', on: string, off: string, On: LucideIcon, Off: LucideIcon) => (
    <button type="button" aria-label={track[key] ? off : on} title={track[key] ? off : on} aria-pressed={track[key]} data-on={track[key] || undefined}
      onClick={() => dispatch('update_track', { trackId: track.id, [key]: !track[key] }, { label: track[key] ? off : on })}>{track[key] ? <On size={13} /> : <Off size={13} />}</button>
  );
  const isRoot = useEditor((s) => s.sequenceId === ROOT), sound = track.type === 'video' || track.type === 'audio';
  return (
    <div className={css.head} data-head={track.id} data-main={(track.main && height >= 52) || undefined} data-fixed={track.main || track.locked || undefined} onPointerDown={(e) => onHeadPointerDown(e, track)} onContextMenu={(e) => { e.stopPropagation(); openContextMenu(e, trackMenu(track)); }}>
      <Icon size={13} className={css.headIcon} /><span className={css.headName} title={label}>{label}</span>
      {toggle('locked', '锁定轨道', '解锁轨道', Lock, LockOpen)}
      {track.type !== 'audio' ? toggle('hidden', '隐藏轨道', '显示轨道', EyeOff, Eye) : <i />}
      {sound ? toggle('muted', '静音轨道', '取消静音', VolumeX, Volume2) : <i />}
      {track.main && height >= 52 && track.clips.length > 0 && isRoot && getAction('workspace.cover') && <button type="button" className={css.cover} onClick={() => { runAction('workspace.cover'); }}><ImagePlus size={12} />封面</button>}
      <i className={css.resize} data-part="resize" title="拖动调整高度，双击恢复" onDoubleClick={(e) => { e.stopPropagation(); setHeight(track, null); }} />
    </div>
  );
});
