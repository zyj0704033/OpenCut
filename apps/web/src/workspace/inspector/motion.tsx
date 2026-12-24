import { cameraMotionOf, objectsIn, stabilizeCoverage, stabilizeZoom, type Clip, type Mask, type Motion, type VideoClip, type VisualClip } from '@opencut/core';
import { Crosshair, LocateFixed, Pencil, RefreshCw, Trash2, Unlink } from 'lucide-react';
import { jobStore } from '@/ai/jobs.ts';
import { dispatch, useEditor } from '@/store';
import { Button, IconButton, Progress, Section, Select, Switch, confirmDialog, promptDialog } from '@/ui';
import { canFollow, follow, isVideoSource, objectMotions, stabilizeClips, startTargeting } from '../lib/targets.ts';
import { useSession } from '../state.ts';
import { PropertyRow, Row } from './rows.tsx';
import css from './inspector.module.css';

const rename = (m: Motion) => void promptDialog('重命名目标', m.name).then((name) => { if (name) dispatch('rename_motion', { motionId: m.id, name }); });

/** 让文字、贴纸、画中画，或某个蒙版，跟着画面里的目标移动 */
export function FollowSection({ clip, mask }: { clip: VisualClip; mask?: Mask }) {
  const draft = useEditor((s) => s.draft), busy = useSession((s) => s.targeting !== null), own = mask ?? clip, target = own.follow ? draft.motions[own.follow.motionId] : undefined, targets = objectMotions(draft);
  if (!mask && !canFollow(clip)) return null;
  const id = mask?.id ?? null, pick = (motionId: string | null = null) => startTargeting(clip.id, id, motionId), subject = mask ? '蒙版' : clip.type === 'text' ? '文字' : clip.type === 'sticker' ? '贴纸' : '画面';
  if (!target) {
    return (
      <Section title="运动跟踪">
        {targets.length > 0 && <Row label="跟随目标"><Select label="跟随目标" value={null} placeholder="选择已有目标" options={targets.map((m) => ({ value: m.id, label: m.name || '未命名目标' }))} onChange={(motionId) => follow(clip.id, id, motionId)} /></Row>}
        <Button block icon={Crosshair} disabled={busy} onClick={() => pick()}>{busy ? '在画面上框选目标' : targets.length ? '框选新目标' : '框选要跟踪的目标'}</Button>
        <p className={css.tip}>{subject}会贴着视频里的人或物移动。先在画面上框住它，再自动逐帧跟踪。</p>
      </Section>
    );
  }
  const { scale, rotation } = own.follow!;
  return (
    <Section title="运动跟踪" actions={<IconButton size="s" icon={Unlink} label="取消跟踪" onClick={() => follow(clip.id, id, null)} />}>
      <Row label="跟随目标"><Select label="跟随目标" value={target.id} options={targets.map((m) => ({ value: m.id, label: m.name || '未命名目标' }))} onChange={(motionId) => follow(clip.id, id, motionId, { scale, rotation })} /><IconButton size="s" icon={RefreshCw} label="重新框选并跟踪" disabled={busy} onClick={() => pick(target.id)} /></Row>
      <Row label="随目标缩放"><span className={css.spacer} /><Switch label="随目标缩放" checked={scale} onChange={(v) => follow(clip.id, id, target.id, { scale: v, rotation }, '跟踪缩放')} /></Row>
      <Row label="随目标旋转"><span className={css.spacer} /><Switch label="随目标旋转" checked={rotation} onChange={(v) => follow(clip.id, id, target.id, { scale, rotation: v }, '跟踪旋转')} /></Row>
      <div className={css.pair}><Button icon={LocateFixed} onClick={() => follow(clip.id, id, target.id, { scale, rotation, place: mask ? 'cover' : 'center' }, mask ? '盖住目标' : '移到目标上')}>{mask ? '盖住目标' : '移到目标上'}</Button><Button icon={Crosshair} disabled={busy} onClick={() => pick()}>框选新目标</Button></div>
    </Section>
  );
}

/** 这段视频里已跟踪的目标：改名、删除 */
export function TargetsSection({ clip }: { clip: Clip }) {
  const draft = useEditor((s) => s.draft), list = objectsIn(draft, clip);
  if (!list.length) return null;
  const remove = async (m: Motion) => {
    const users = [draft.tracks, ...Object.values(draft.compounds).map((c) => c.tracks)].flat().flatMap((t) => t.clips).filter((c) => ('follow' in c && c.follow?.motionId === m.id) || ('masks' in c && c.masks.some((x) => x.follow?.motionId === m.id))).length;
    if (!users || await confirmDialog({ title: '删除跟踪目标', message: `有 ${users} 个片段正跟着「${m.name}」移动，删除后会停在各自原来的位置。`, confirm: '删除', danger: true })) dispatch('remove_motions', { motionIds: [m.id] });
  };
  return <Section title="已跟踪的目标">{list.map((m) => <div key={m.id} className={css.target} data-motion={m.id}><Crosshair size={13} /><span>{m.name || '未命名目标'}</span><IconButton size="s" icon={Pencil} label="重命名目标" onClick={() => rename(m)} /><IconButton size="s" icon={Trash2} label="删除目标" onClick={() => void remove(m)} /></div>)}</Section>;
}

const TITLE = '视频防抖';
export function StabilizeSection({ clips }: { clips: readonly Clip[] }) {
  const draft = useEditor((s) => s.draft), job = jobStore((s) => s.jobs.find((j) => j.title === TITLE));
  if (!clips.every(isVideoSource)) return null;
  const videos = clips as readonly VideoClip[], first = videos[0]!, on = videos.every((c) => c.stabilize), ready = on && videos.every((c) => cameraMotionOf(draft, c)), covered = Math.min(...videos.map((c) => stabilizeCoverage(draft, c)));
  const cut = 1 - 1 / stabilizeZoom(draft, first), off = () => dispatch('set_stabilization', { clipIds: videos.map((c) => c.id), strength: null }, { label: '关闭防抖' });
  return (
    <Section title={TITLE} enabled={on || job !== undefined} onToggle={(v) => { if (job) { job.cancel(); return; } if (v) void stabilizeClips(videos); else off(); }}
      actions={ready && !job ? <span className={css.note} data-testid="stabilize-cut" title="为补偿晃动，画面边缘会裁掉一些">裁切 {Math.round(cut * 100)}%</span> : undefined}>
      {job ? <div className={css.analysis}><div><span>{job.detail}</span><button type="button" className={css.textAction} onClick={job.cancel}>取消</button></div><Progress value={job.ratio ?? 0} /></div> : (
        <>
          <PropertyRow clips={videos} path="stabilize.strength" label="强度" />
          {covered < 0.98 && <div className={css.notice}><span>有 {Math.max(1, Math.round((1 - covered) * 100))}% 的画面还没分析</span><Button size="s" icon={RefreshCw} onClick={() => void stabilizeClips(videos, first.stabilize?.strength ?? 0.5, true)}>补充分析</Button></div>}
        </>
      )}
    </Section>
  );
}
