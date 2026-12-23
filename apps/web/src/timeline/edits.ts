import {
  ROOT, alignToFrame, call, catalog, clipEnd, contains, isPictureClip, isTimedClip, sourceToClipTime, clipToSourceTime,
  type AudioClip, type Clip, type RawCall, type Track,
} from '@opencut/core';
import { runSmartTool } from '@/ai/run.ts';
import { insertItems } from '@/app/insert.ts';
import { services } from '@/app/services.ts';
import { currentSequence, dispatch, dispatchAll, editorStore, playbackStore, selectClips, selectedClips } from '@/store';
import { toast } from '@/ui';
import { reveal } from './view.ts';

const now = () => playbackStore.getState().timeMs;
const fps = () => editorStore.getState().draft.canvas.fps;
const sequenceId = () => editorStore.getState().sequenceId;
const openTracks = (): Track[] => currentSequence().tracks.filter((t) => !t.locked);
export const isMagneticTrack = (track: Track): boolean => track.main && sequenceId() === ROOT && editorStore.getState().draft.settings.mainMagnetic;
export const trackOf = (clipId: string): Track | undefined => currentSequence().tracks.find((t) => t.clips.some((c) => c.id === clipId));

/** 播放头是否落在片段内部（不含边缘） */
const inside = (c: Clip, ms: number) => c.startMs < ms && clipEnd(c) > ms;
/** 播放头处要操作的片段：选中的优先，其次主轨，最后是其余轨道 */
export function clipsAtPlayhead(ms = now()): Clip[] {
  const tracks = openTracks(), here = tracks.flatMap((t) => t.clips.filter((c) => inside(c, ms))), chosen = new Set(editorStore.getState().selectedClipIds);
  const picked = here.filter((c) => chosen.has(c.id));
  if (picked.length) return picked;
  const main = tracks.find((t) => t.main)?.clips.filter((c) => inside(c, ms)) ?? [];
  return main.length ? main : here;
}
export function split(ids: string[], atMs = now()): void {
  const r = dispatch('split_clips', { clipIds: ids, atMs: Math.round(atMs), sequenceId: sequenceId() });
  if (r.ok) selectClips(r.result.splits.filter((s) => ids.includes(s.leftId)).map((s) => s.rightId));
}
export function splitAll(): void { dispatch('split_clips', { atMs: now(), sequenceId: sequenceId() }, { label: '全部分割' }); }

/** 删除播放头左侧或右侧的部分。非磁吸轨道保持剩余部分原位 */
export function trimToPlayhead(side: 'left' | 'right'): void {
  const ms = now(), clips = clipsAtPlayhead(ms);
  if (!clips.length) return;
  // 主轨左侧裁掉后内容前移，播放头跟到原片段开头，继续剪辑时位置自然
  const main = clips.find((c) => isMagneticTrack(trackOf(c.id)!));
  // 主轨最后处理：它的补位会带动其他轨道，先裁其他轨道才对得上播放头
  const ordered = [...clips.filter((c) => c !== main), ...(main ? [main] : [])];
  const r = dispatchAll(ordered.map((c) => call('trim_clip', { clipId: c.id, ...(side === 'left' ? { startMs: ms } : { endMs: ms }) })), { label: side === 'left' ? '向左裁剪' : '向右裁剪' });
  if (r.ok && side === 'left' && main) void services().media.player.seek(main.startMs);
}

/** 所有轨道的剪切点，升序去重 */
export function cutPoints(): number[] {
  return [...new Set([0, ...currentSequence().tracks.flatMap((t) => t.clips.flatMap((c) => [c.startMs, clipEnd(c)]))])].sort((a, b) => a - b);
}
export function jump(points: readonly number[], direction: 1 | -1): void {
  const ms = now(), next = direction > 0 ? points.find((p) => p > ms) : points.findLast((p) => p < ms);
  if (next !== undefined) { void services().media.player.seek(next); reveal(next); }
}
export function selectSide(side: 'left' | 'right'): void {
  const ms = now(), chosen = openTracks().flatMap((t) => t.clips).filter((c) => (side === 'left' ? c.startMs < ms : clipEnd(c) > ms));
  if (chosen.length) selectClips(chosen.map((c) => c.id));
}
/** 整体平移选中片段若干帧；磁吸主轨改为与前后片段换位 */
export function nudge(frames: number): void {
  const clips = selectedClips();
  if (!clips.length) return;
  const main = clips.filter((c) => isMagneticTrack(trackOf(c.id)!)), rest = clips.filter((c) => !main.includes(c));
  if (main.length && !rest.length) {
    const all = trackOf(main[0]!.id)!.clips, first = all.indexOf(main[0]!), target = Math.max(0, first + Math.sign(frames));
    dispatch('move_clips', { moves: main.map((c) => ({ clipId: c.id, index: target })) }, { label: '调整顺序' });
    return;
  }
  const shift = Math.max((frames * 1000) / fps(), -Math.min(...rest.map((c) => c.startMs)));
  dispatch('move_clips', { moves: rest.map((c) => ({ clipId: c.id, startMs: Math.round(alignToFrame(c.startMs + shift, fps())) })), conflict: 'error' }, { mergeKey: 'timeline.nudge', silent: true });
}

// ---------- 片段操作 ----------

export function freeze(): void {
  const clip = clipsAtPlayhead().find((c) => c.type === 'video') ?? currentSequence().tracks.flatMap((t) => t.clips).find((c) => c.type === 'video' && contains(c, now()));
  if (!clip) return;
  const r = dispatch('freeze_frame', { clipId: clip.id, atMs: now() });
  if (r.ok) selectClips([r.result.freezeClipId]);
}
export function createCompound(): void {
  const r = dispatch('create_compound', { clipIds: editorStore.getState().selectedClipIds });
  if (r.ok) selectClips([r.result.clipId]);
}
export function dissolveCompound(id: string): void { const r = dispatch('dissolve_compound', { clipId: id }); if (r.ok) selectClips(r.result.clipIds); }
/** 片段之后紧邻的画面片段；没有则不能加转场 */
export function nextNeighbor(clipId: string): Clip | undefined {
  const clips = trackOf(clipId)?.clips ?? [], i = clips.findIndex((c) => c.id === clipId), clip = clips[i], next = clips[i + 1];
  return clip && next && isPictureClip(clip) && clipEnd(clip) === next.startMs ? next : undefined;
}
export function addDefaultTransition(clipId: string): void {
  const resource = catalog.list('transition')[0];
  if (resource) insertItems([{ kind: 'resource', resourceId: resource.id }], { clipId });
}
/** 删除轨道上 atMs 处的空隙，后面的片段左移 */
export function gapAt(track: Track, ms: number): { startMs: number; endMs: number } | null {
  const next = track.clips.find((c) => c.startMs > ms), previous = track.clips.findLast((c) => c.startMs <= ms);
  if (!next || (previous && clipEnd(previous) > ms)) return null;
  return { startMs: previous ? clipEnd(previous) : 0, endMs: next.startMs };
}
export function closeGap(track: Track, gap: { startMs: number; endMs: number }): void {
  const shift = gap.endMs - gap.startMs;
  dispatch('move_clips', { moves: track.clips.filter((c) => c.startMs >= gap.endMs).map((c) => ({ clipId: c.id, startMs: c.startMs - shift })) }, { label: '删除间隙' });
}

// ---------- 踩点 ----------

export const selectedAudio = (): AudioClip[] => selectedClips().filter((c): c is AudioClip => c.type === 'audio');
export function toggleBeat(): void {
  const ms = now(), calls: RawCall[] = [];
  for (const clip of selectedAudio()) {
    if (!contains(clip, ms)) continue;
    const at = Math.round(clipToSourceTime(clip, ms - clip.startMs)), close = 1000 / fps() / 2;
    const hit = clip.beatsMs.find((b) => Math.abs(sourceToClipTime(clip, b) + clip.startMs - ms) <= close);
    calls.push(call('set_beats', { clipId: clip.id, beatsMs: hit === undefined ? [...clip.beatsMs, at] : clip.beatsMs.filter((b) => b !== hit) }));
  }
  if (calls.length) dispatchAll(calls, { label: '踩点' });
}
export const autoBeats = (): Promise<unknown> => runSmartTool('mark_beats', { clipIds: selectedAudio().map((c) => c.id) });
export const clearBeats = (): void => { dispatchAll(selectedAudio().map((c) => call('set_beats', { clipId: c.id, beatsMs: [] })), { label: '清空踩点' }); };

// ---------- 属性 ----------

export const hasSound = (c: Clip): boolean => isTimedClip(c) && !(c.type === 'video' && (c.audioDetached || c.freezeMs !== null || !editorStore.getState().draft.assets[c.assetId]?.hasAudio));
/** 开关类操作：全部已开则关闭，否则全部打开 */
export function toggleProperty(clips: readonly Clip[], path: 'disabled' | 'audio.muted', read: (c: Clip) => boolean, label: (on: boolean) => string): void {
  if (!clips.length) return;
  const on = !clips.every(read);
  dispatch('set_properties', { clipIds: clips.map((c) => c.id), properties: { [path]: on } }, { label: label(on) });
}
