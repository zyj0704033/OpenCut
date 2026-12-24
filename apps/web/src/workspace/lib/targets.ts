import {
  call, clipBox, clipEnd, clipToSourceTime, contains, localTime, pictureSize, pictureToSource, resolveClip, rotatePoint, sourceToClipTime, sourceToPicture, stabilizeAt, stabilizeCoverage, toBoxSpace,
  type Box, type Clip, type Draft, type Follow, type Motion, type Point, type RawCall, type VideoClip, type VisualClip,
} from '@opencut/core';
import { runJob } from '@/ai/jobs.ts';
import { services } from '@/app/services.ts';
import type { TargetBox, TrackResult } from '@/contracts';
import { currentSequence, dispatchAll, editorStore, playbackStore, selectClips } from '@/store';
import { toast } from '@/ui';
import { sessionStore, type Targeting } from '../state.ts';

/** 文字、贴纸、画中画可以跟随目标；主轨片段位置固定 */
export const canFollow = (clip: Clip): clip is VisualClip => 'transform' in clip && !currentSequence().tracks.some((t) => t.main && t.clips.some((c) => c.id === clip.id));
export const isVideoSource = (clip: Clip): clip is VideoClip => clip.type === 'video' && clip.freezeMs === null;

/** 素材时刻：片段在时间线某一刻显示的画面 */
export function sourceTimeOf(draft: Draft, clip: VideoClip, timeMs: number): number {
  const { source } = clip;
  return Math.min(source.startMs + source.durationMs - 1, Math.max(source.startMs, clipToSourceTime(clip, localTime(draft, clip, timeMs))));
}
interface Placed { clip: VideoClip; shown: VideoClip; box: Box; size: { width: number; height: number }; sourceMs: number }
function placed(draft: Draft, sequenceId: string, clip: VideoClip, timeMs: number): Placed {
  const shown = resolveClip(draft, sequenceId, clip, timeMs), size = pictureSize(draft, clip);
  return { clip, shown, size, box: clipBox(shown, draft.canvas, size), sourceMs: sourceTimeOf(draft, clip, timeMs) };
}
/** 目标所在的视频：给蒙版选目标时优先片段自己，其余取指针处最上层的视频 */
export function hostAt(point: Point, timeMs: number, targeting: Pick<Targeting, 'clipId' | 'maskId'>): VideoClip | null {
  const { committed: draft, sequenceId } = editorStore.getState();
  const clips = [...currentSequence().tracks].reverse().filter((t) => t.type === 'video' && !t.hidden).flatMap((t) => t.clips).filter((c): c is VideoClip => isVideoSource(c) && !c.disabled && contains(c, timeMs) && (targeting.maskId !== null || c.id !== targeting.clipId));
  const hit = clips.filter((c) => { const { box } = placed(draft, sequenceId, c, timeMs), p = toBoxSpace(box, point); return Math.abs(p.x) <= box.width / 2 && Math.abs(p.y) <= box.height / 2; });
  return hit.find((c) => targeting.maskId !== null && c.id === targeting.clipId) ?? hit[0] ?? null;
}

const clamp = (v: number) => Math.min(1, Math.max(0, v));
/** 画布上的矩形（像素）→ 素材画面中的目标框 */
export function boxToSource(rect: { x: number; y: number; width: number; height: number }, host: VideoClip, timeMs: number): TargetBox {
  const { committed: draft, sequenceId } = editorStore.getState(), at = placed(draft, sequenceId, host, timeMs), shift = stabilizeAt(draft, host, at.sourceMs);
  const map = (x: number, y: number) => { const p = toBoxSpace(at.box, { x, y }); return pictureToSource({ x: p.x / at.box.width, y: p.y / at.box.height }, at.shown, at.size, shift); };
  const [a, b, c, d] = [map(rect.x, rect.y), map(rect.x + rect.width, rect.y), map(rect.x + rect.width, rect.y + rect.height), map(rect.x, rect.y + rect.height)] as const;
  // 画面没有倾斜时四角仍是正矩形，裁到画面以内
  const xs = [a.x, b.x, c.x, d.x], ys = [a.y, b.y, c.y, d.y], edge = { x: (b.x - a.x) * at.size.width, y: (b.y - a.y) * at.size.height }, tilt = (Math.atan2(edge.y, edge.x) * 180) / Math.PI, quarter = Math.abs(tilt / 90 - Math.round(tilt / 90)) < 0.01;
  if (quarter) {
    const [left, right, top, bottom] = [clamp(Math.min(...xs)), clamp(Math.max(...xs)), clamp(Math.min(...ys)), clamp(Math.max(...ys))];
    return { x: (left + right) / 2, y: (top + bottom) / 2, width: right - left, height: bottom - top };
  }
  const side = { x: (d.x - a.x) * at.size.width, y: (d.y - a.y) * at.size.height }, turn = tilt > 90 ? tilt - 180 : tilt < -90 ? tilt + 180 : tilt;
  return { x: clamp((a.x + c.x) / 2), y: clamp((a.y + c.y) / 2), width: Math.min(1, Math.hypot(edge.x, edge.y) / at.size.width), height: Math.min(1, Math.hypot(side.x, side.y) / at.size.height), rotation: turn };
}
/** 素材中的目标框 → 画布上的四角 */
export function sourceToCorners(box: TargetBox, host: VideoClip, timeMs: number, sourceMs: number): Point[] {
  const { draft, sequenceId } = editorStore.getState(), at = placed(draft, sequenceId, host, timeMs), shift = stabilizeAt(draft, host, sourceMs);
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => {
    const v = rotatePoint({ x: (i * box.width * at.size.width) / 2, y: (j * box.height * at.size.height) / 2 }, box.rotation ?? 0);
    const p = sourceToPicture({ x: box.x + v.x / at.size.width, y: box.y + v.y / at.size.height }, at.shown, at.size, shift), q = rotatePoint({ x: p.x * at.box.width, y: p.y * at.box.height }, at.box.rotation);
    return { x: at.box.cx + q.x, y: at.box.cy + q.y };
  });
}

// ---------- 跟踪 ----------

export const objectMotions = (draft: Draft): Motion[] => Object.values(draft.motions).filter((m) => m.kind === 'object');
const nextName = (draft: Draft): string => { const names = new Set(objectMotions(draft).map((m) => m.name)); let n = 1; while (names.has(`目标 ${n}`)) n++; return `目标 ${n}`; };
/** 一段素材较长时只跟踪跟随者出现的那一段，前后各留一秒 */
const WHOLE_MS = 60_000;
export function trackRange(draft: Draft, host: VideoClip, follower: Pick<Clip, 'startMs' | 'durationMs'>): { startMs: number; endMs: number } {
  const from = host.source.startMs, to = from + host.source.durationMs;
  if (host.source.durationMs <= WHOLE_MS) return { startMs: from, endMs: to };
  const a = sourceTimeOf(draft, host, Math.max(host.startMs, follower.startMs)), b = sourceTimeOf(draft, host, Math.min(clipEnd(host) - 1, clipEnd(follower as Clip)));
  return { startMs: Math.round(Math.max(from, Math.min(a, b) - 1000)), endMs: Math.round(Math.min(to, Math.max(a, b) + 1000)) };
}

let abort: AbortController | null = null;
export function startTargeting(clipId: string, maskId: string | null = null, motionId: string | null = null): void {
  services().media.player.pause();
  selectClips([clipId]);
  const { timeMs } = playbackStore.getState(), clip = currentSequence().tracks.flatMap((t) => t.clips).find((c) => c.id === clipId)!;
  // 播放头在片段之外时先跳进去，框选时才看得到它
  if (!contains(clip, timeMs)) void services().media.player.seek(clip.startMs);
  sessionStore.setState({ targeting: { clipId, maskId, motionId, progress: null, live: null }, colorPick: null, editingTextId: null });
}
export function stopTargeting(): void { abort?.abort(); abort = null; services().media.player.scrub(null); sessionStore.setState({ targeting: null }); }

/** 从框选的位置开始跟踪，完成后保存轨迹并让片段跟随，作为一步历史 */
export async function runTracking(rect: { x: number; y: number; width: number; height: number }): Promise<void> {
  const { targeting } = sessionStore.getState();
  if (!targeting || targeting.progress !== null) return;
  const { committed: draft, projectId } = editorStore.getState(), { timeMs } = playbackStore.getState(), { tracker, media } = services();
  const host = hostAt({ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, timeMs, targeting), follower = currentSequence().tracks.flatMap((t) => t.clips).find((c) => c.id === targeting.clipId);
  if (!host || !follower) { toast.info('这里没有可以跟踪的视频画面，请框在视频里的人或物上'); return; }
  const asset = draft.assets[host.assetId]!, atMs = sourceTimeOf(draft, host, timeMs), box = boxToSource(rect, host, timeMs), range = trackRange(draft, host, follower);
  const control = (abort = new AbortController()), patch = (p: Partial<Targeting>) => sessionStore.setState((s) => (s.targeting && !control.signal.aborted ? { targeting: { ...s.targeting, ...p } } : s));
  patch({ progress: 0, live: { hostId: host.id, box, sourceMs: atMs } });
  let painted = 0;
  const result = await runJob<TrackResult | null>('跟踪目标', (job) => {
    job.signal.addEventListener('abort', () => control.abort(), { once: true });
    return tracker.track({ asset, atMs, box, startMs: Math.min(range.startMs, atMs), endMs: Math.max(range.endMs, atMs + 1) }, {
      signal: job.signal,
      onProgress: (ratio) => { job.update('正在逐帧跟踪', ratio); patch({ progress: ratio }); },
      onSample: (sourceMs, now) => { const t = performance.now(); if (t - painted < 90) return; painted = t; patch({ live: { hostId: host.id, box: now, sourceMs } }); },
    });
  }, { signal: control.signal });
  const cancelled = control.signal.aborted;
  if (abort === control) stopTargeting();
  if (cancelled || editorStore.getState().projectId !== projectId) return;
  if (!result) { toast.info('没能跟上这个目标。换一个轮廓清楚、和背景有反差的位置再试'); return; }
  const { lost, ...data } = result, save: RawCall = call('save_motion', { ...data, kind: 'object', assetId: asset.id, name: targeting.motionId ? draft.motions[targeting.motionId]?.name ?? '' : nextName(draft), ...(targeting.motionId ? { motionId: targeting.motionId } : {}) });
  const follow: RawCall = { name: 'set_follow', params: { clipIds: [targeting.clipId], ...(targeting.maskId ? { maskId: targeting.maskId } : {}), motionId: '$0.motionId', atMs: Math.round(timeMs) } };
  const r = dispatchAll([save, follow], { label: '运动跟踪' });
  if (!r.ok) return;
  if (lost) toast.info(lost.message, { durationMs: 6000 }); else toast.success('跟踪完成，播放看看效果');
}
/** 换成跟随另一个已有目标，或只改跟随方式。以播放头所在画面为准，位置不跳动 */
export function follow(clipId: string, maskId: string | null, motionId: string | null, options: Partial<Pick<Follow, 'scale' | 'rotation'>> & { place?: 'keep' | 'center' | 'cover' } = {}, label = motionId ? '运动跟踪' : '取消跟踪'): boolean {
  return dispatchAll([call('set_follow', { clipIds: [clipId], ...(maskId ? { maskId } : {}), motionId, atMs: Math.round(playbackStore.getState().timeMs), ...options })], { label }).ok;
}

// ---------- 防抖 ----------

/** 分析镜头运动并开启防抖。已有完整分析时直接开启；多段素材依次分析，一次提交 */
export async function stabilizeClips(clips: readonly VideoClip[], strength = 0.5, again = false): Promise<void> {
  const { committed: draft, projectId } = editorStore.getState(), { media } = services();
  const todo = clips.filter((c) => again || stabilizeCoverage(draft, c) < 0.999);
  const calls: RawCall[] = [], failed = new Set<string>();
  if (todo.length) {
    let blank = '';
    const done = await runJob('视频防抖', async (job) => {
      for (const [i, clip] of todo.entries()) {
        const asset = draft.assets[clip.assetId]!, { source } = clip, name = todo.length > 1 ? `分析镜头 ${i + 1}/${todo.length}` : '分析镜头运动';
        job.update(name, i / todo.length);
        const data = await media.camera.analyze(asset, { startMs: source.startMs, endMs: source.startMs + source.durationMs }, { signal: job.signal, onProgress: (r) => job.update(name, (i + r) / todo.length) });
        if (data) calls.push(call('save_motion', { ...data, kind: 'camera', assetId: asset.id, name: '' })); else { failed.add(clip.id); blank = asset.name; }
      }
      return true;
    });
    if (!done || editorStore.getState().projectId !== projectId) return;
    if (blank) { toast.info(`「${blank}」的画面太暗或缺少细节，分析不出镜头运动`); }
  }
  const ids = clips.map((c) => c.id).filter((id) => !failed.has(id) && currentSequence().tracks.some((t) => t.clips.some((c) => c.id === id)));
  if (ids.length) dispatchAll([...calls, call('set_stabilization', { clipIds: ids, strength })], { label: '视频防抖' });
}
/** 素材某一刻在时间线上的位置，限制在片段范围内 */
export const clipToTimeline = (clip: VideoClip, sourceMs: number): number => Math.min(clipEnd(clip) - 1, Math.max(clip.startMs, Math.round(clip.startMs + sourceToClipTime(clip, sourceMs))));
