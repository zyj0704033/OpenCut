import { isDraft, current } from 'immer';
import {
  ROOT, TRACK_ACCEPTS, isPictureClip, isTimedClip, isVisualClip, trackTypeForClip,
  type Clip, type CompoundClip, type Draft, type Sequence, type TimedClip, type Track, type TrackType,
} from '../schema/index.ts';
import { mainTrack, type ClipLocation } from '../scene.ts';
import { alignToFrame, alignedDuration, clipEnd, clipToSourceTime, sourceToTimelineDuration, frameToMs } from '../time.ts';
import { sourceDurationOf, trimBounds as boundsOf } from '../trim-bounds.ts';
import { TRACK_LABELS, CLIP_LABELS, type CommandContext } from './context.ts';

/** 取消代理，得到可安全返回或克隆的普通对象 */
export const plain = <T>(value: T): T => (isDraft(value) ? (current(value as object) as T) : value);
/** 深拷贝成可自由修改的对象。plain() 的结果可能含冻结部分，要改内部字段时用它 */
export const clone = <T>(value: T): T => JSON.parse(JSON.stringify(plain(value))) as T;

/** 磁吸只作用于主时间线；复合片段内部保留原有间隙，保证合成前后画面一致 */
export const isMagnetic = (draft: Draft, track: Track): boolean =>
  track.main && draft.settings.mainMagnetic && draft.tracks.some((t) => t.id === track.id);
export const frameMs = (ctx: CommandContext): number => frameToMs(1, ctx.fps);

// ---------- 轨道 ----------

const RANK: Record<TrackType, number> = { audio: 0, video: 1, adjustment: 2, filter: 2, effect: 2, sticker: 3, text: 4 };

/** 新建轨道。index 为 tracks 数组下标；会被限制在合法区间（音频在主轨之下，其余在主轨之上）。 */
export function createTrack(ctx: CommandContext, sequence: Sequence, type: TrackType, index?: number): Track {
  const main = sequence.tracks.findIndex((t) => t.main);
  let at = index;
  if (at === undefined) {
    if (type === 'audio') at = 0;
    else { at = main + 1; sequence.tracks.forEach((t, i) => { if (i > main && RANK[t.type] <= RANK[type]) at = i + 1; }); }
  }
  at = type === 'audio' ? Math.min(Math.max(0, at), main) : Math.min(Math.max(main + 1, at), sequence.tracks.length);
  const track: Track = { id: ctx.newId('track'), type, main: false, name: '', muted: false, locked: false, hidden: false, clips: [] };
  sequence.tracks.splice(at, 0, track);
  return sequence.tracks[at]!;
}
export function assertAccepts(ctx: CommandContext, track: Track, clip: Pick<Clip, 'type'>, path: string): void {
  if (!TRACK_ACCEPTS[track.type].includes(clip.type)) {
    ctx.fail('TYPE_MISMATCH', `${TRACK_LABELS[track.type]}轨道 ${track.id} 不能放${CLIP_LABELS[clip.type]}片段`, path, '省略 trackId 可自动选择轨道，或传 "new" 新建轨道');
  }
}
export const isFree = (track: Track, startMs: number, endMs: number, ignore?: ReadonlySet<string>): boolean =>
  track.clips.every((c) => ignore?.has(c.id) || clipEnd(c) <= startMs || c.startMs >= endMs);

/** 同 isFree，用于已排好序且互不重叠的轨道，片段再多也只看切点附近 */
function isOpen(track: Track, startMs: number, endMs: number): boolean {
  const next = firstAfter(track.clips, startMs), previous = track.clips[next - 1];
  return (!previous || clipEnd(previous) <= startMs || previous.startMs >= endMs) && (next >= track.clips.length || track.clips[next]!.startMs >= endMs);
}
/** 第一个开始时间晚于 ms 的位置 */
function firstAfter(clips: readonly Clip[], ms: number): number {
  let lo = 0, hi = clips.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (clips[mid]!.startMs > ms) hi = mid; else lo = mid + 1; }
  return lo;
}

// ---------- 放置 ----------

export type ConflictPolicy = 'newTrack' | 'push' | 'overwrite' | 'error';
export interface PlaceOptions {
  /** 轨道 ID；'main' 主轨；'new' 新建轨道；缺省自动选择 */
  trackId?: string;
  newTrackIndex?: number;
  /** 仅磁吸主轨：插入到第几个 */
  index?: number;
  conflict?: ConflictPolicy;
  path?: string;
}

function sortedInsert(track: Track, clip: Clip): void {
  track.clips.splice(firstAfter(track.clips, clip.startMs), 0, clip);
}

/** 磁吸主轨上，左边缘落在 startMs 的片段应插到第几位 */
export function magneticIndex(track: Track, startMs: number): number {
  const i = track.clips.findIndex((c) => c.startMs + c.durationMs / 2 > startMs);
  return i < 0 ? track.clips.length : i;
}

/** 把片段放进序列（片段此刻不在任何轨道上）。返回所在轨道。 */
export function placeClip(ctx: CommandContext, sequence: Sequence, clip: Clip, startMs: number, options: PlaceOptions = {}): Track {
  const { conflict = 'newTrack', path = 'trackId' } = options;
  const type = trackTypeForClip(clip.type);
  const start = alignToFrame(startMs, ctx.fps);
  clip.startMs = start;
  clip.durationMs = alignedDuration(start, clip.durationMs, ctx.fps);
  const end = clipEnd(clip);

  let track: Track | undefined;
  if (options.trackId === 'main') track = mainTrack(sequence);
  else if (options.trackId === 'new') track = createTrack(ctx, sequence, type, options.newTrackIndex);
  else if (options.trackId !== undefined) {
    track = sequence.tracks.find((t) => t.id === options.trackId)
      ?? ctx.fail('NOT_FOUND', `轨道 ${options.trackId} 不在该时间线中`, path, `可用轨道：${sequence.tracks.map((t) => `${t.id}(${t.type})`).join(', ')}`);
  } else {
    const candidates = sequence.tracks.filter((t) => t.type === type && !t.main && !t.locked && !t.hidden);
    track = candidates.find((t) => isOpen(t, start, end)) ?? createTrack(ctx, sequence, type);
  }
  if (track.locked) ctx.fail('LOCKED', `轨道 ${track.id} 已锁定`, path, '先用 update_track 解锁');
  assertAccepts(ctx, track, clip, path);

  if (isMagnetic(ctx.draft, track)) {
    track.clips.splice(options.index ?? magneticIndex(track, start), 0, clip);
    return track;
  }
  if (!isOpen(track, start, end)) {
    if (conflict === 'error') {
      const hit = track.clips.find((c) => clipEnd(c) > start && c.startMs < end)!;
      ctx.fail('OVERLAP', `轨道 ${track.id} 在 ${start}-${end}ms 已被 ${hit.id}(${hit.startMs}-${clipEnd(hit)}ms) 占用`, path, `换个时间，或将 conflict 设为 newTrack / push / overwrite`);
    }
    if (conflict === 'newTrack') {
      const at = sequence.tracks.findIndex((t) => t.id === track!.id);
      const near = sequence.tracks.slice(at + 1).find((t) => t.type === type && !t.locked && isOpen(t, start, end));
      track = near ?? createTrack(ctx, sequence, type, type === 'audio' ? at : at + 1);
    }
    if (conflict === 'overwrite') clearRange(ctx, track, start, end);
    if (conflict === 'push') {
      const covering = track.clips.find((c) => c.startMs < start && clipEnd(c) > start);
      if (covering) moveTo(ctx, clip, clipEnd(covering));
      sortedInsert(track, clip);
      pushRight(ctx, track, clip.id);
      return track;
    }
  }
  sortedInsert(track, clip);
  return track;
}

/** clipId 之后的片段若与前面重叠则依次右移 */
export function pushRight(ctx: CommandContext, track: Track, clipId: string): void {
  for (let i = track.clips.findIndex((c) => c.id === clipId) + 1; i < track.clips.length; i++) {
    const previous = track.clips[i - 1]!, clip = track.clips[i]!;
    if (clip.startMs >= clipEnd(previous)) break;
    moveTo(ctx, clip, clipEnd(previous));
  }
}

/** 移动并保持帧数不变 */
export function moveTo(ctx: CommandContext, clip: Clip, startMs: number): void {
  const start = alignToFrame(startMs, ctx.fps), duration = alignedDuration(start, clip.durationMs, ctx.fps);
  if (clip.startMs !== start) clip.startMs = start;
  if (clip.durationMs !== duration) clip.durationMs = duration;
}

/** 从轨道取下片段（仍是可修改的代理），随后应交给 placeClip */
export function detach(location: ClipLocation): Clip {
  return (location.track.clips.splice(location.track.clips.findIndex((c) => c.id === location.clip.id), 1)[0]!);
}

/** 一次取下多个片段；所在轨道的列表换成普通数组，随后逐个放回时不必反复移动代理 */
export function detachAll(ctx: CommandContext, clipIds: readonly string[]): Map<string, Clip> {
  const wanted = new Set(clipIds), taken = new Map<string, Clip>(), touched = new Map(clipIds.map((id) => { const { track } = ctx.find(id); return [track.id, track] as const; }));
  for (const track of touched.values()) {
    const kept: Clip[] = [];
    for (const c of track.clips) if (wanted.has(c.id)) taken.set(c.id, c); else kept.push(c);
    track.clips = kept;
  }
  return taken;
}

// ---------- 裁切窗口 ----------

export const sourceLimit = (ctx: CommandContext, clip: Clip): number => sourceDurationOf(ctx.draft, clip);
export const trimBounds = (ctx: CommandContext, clip: Clip): [number, number] => boundsOf(ctx.draft, plain(clip));

export const shiftKeyframes = (clip: Clip, deltaMs: number): void => {
  if (deltaMs) for (const path in clip.keyframes) for (const k of clip.keyframes[path]!) k.timeMs = Math.round(k.timeMs + deltaMs);
};

/** 让片段只保留 [from, to) 这段（片段内毫秒，可超出当前范围以延长），内容在时间线上保持原位。 */
export function setWindow(ctx: CommandContext, clip: Clip, from: number, to: number): void {
  if (isTimedClip(clip) && !(clip.type === 'video' && clip.freezeMs !== null)) {
    const timing = plain(clip) as TimedClip, limit = sourceLimit(ctx, clip);
    const a = clipToSourceTime(timing, from), b = clipToSourceTime(timing, to);
    // 没动的一端保留原值，避免反复取整累积误差
    const old = timing.source, oldEnd = old.startMs + old.durationMs;
    let lo = Math.round(Math.min(a, b)), hi = Math.round(Math.max(a, b));
    if (from === 0) { if (timing.reversed) hi = oldEnd; else lo = old.startMs; }
    if (to === clip.durationMs) { if (timing.reversed) lo = old.startMs; else hi = oldEnd; }
    lo = Math.min(Math.max(0, lo), Math.max(0, limit - 1));
    hi = Math.max(lo + 1, Math.min(limit, hi));
    clip.source = { startMs: lo, durationMs: hi - lo };
  }
  shiftKeyframes(clip, -from);
  if (clip.type === 'text' && clip.caption) for (const w of clip.caption.words) { w.startMs = Math.round(w.startMs - from); w.endMs = Math.round(w.endMs - from); }
  clip.startMs = Math.max(0, Math.round(clip.startMs + from));
  clip.durationMs = Math.max(1, Math.round(to - from));
}

/** 复制片段并换新 ID（含特效、蒙版、转场 ID 与对应关键帧路径）。复合片段的内容一并复制，互不影响。 */
export function cloneClip<C extends Clip>(ctx: CommandContext, source: C): C {
  const clip = clone(source) as Clip;
  clip.id = ctx.newId('clip');
  if (isPictureClip(clip)) {
    if (clip.transition) clip.transition.id = ctx.newId('tr');
    for (const [root, prefix] of [['effects', 'fx'], ['masks', 'mask']] as const) for (const item of clip[root]) {
      const from = `${root}.${item.id}.`;
      item.id = ctx.newId(prefix);
      for (const path of Object.keys(clip.keyframes)) if (path.startsWith(from)) {
        clip.keyframes[`${root}.${item.id}.${path.slice(from.length)}`] = clip.keyframes[path]!;
        delete clip.keyframes[path];
      }
    }
  }
  // 蒙版跟随自己画面里的目标时，副本跟随副本自己
  if (isPictureClip(clip)) for (const m of clip.masks) if (m.follow?.clipId === source.id) m.follow.clipId = clip.id;
  if (clip.type === 'compound') clip.compoundId = cloneCompound(ctx, clip);
  return clip as C;
}
function cloneCompound(ctx: CommandContext, clip: CompoundClip): string {
  const inner = clone(ctx.compound(clip.compoundId));
  const id = ctx.newId('compound');
  const tracks = inner.tracks.map((t) => ({ ...t, id: ctx.newId('track'), clips: cloneSet(ctx, t.clips) }));
  ctx.draft.compounds[id] = { ...inner, id, tracks, markers: inner.markers.map((m) => ({ ...m, id: ctx.newId('marker') })) };
  return id;
}
/** 复制一组片段，组内的联动、编组、分离关系映射到新 ID */
export function cloneSet(ctx: CommandContext, clips: readonly Clip[]): Clip[] {
  const map = new Map<string, string>();
  const remap = (old: string, prefix: string) => { if (!map.has(old)) map.set(old, ctx.newId(prefix)); return map.get(old)!; };
  const copies = clips.map((c) => { const copy = cloneClip(ctx, c); map.set(c.id, copy.id); return copy; });
  for (const c of copies) {
    if (c.linkId) c.linkId = remap(c.linkId, 'link');
    if (c.groupId) c.groupId = remap(c.groupId, 'group');
    if (c.type === 'audio' && c.detachedFrom) c.detachedFrom = map.get(c.detachedFrom) ?? null;
    if (c.type === 'text' && c.caption) c.caption.groupId = remap(c.caption.groupId, 'cap');
    // 连同目标所在片段一起复制时，跟随副本里的那一个
    if (isVisualClip(c) && c.follow) c.follow.clipId = map.get(c.follow.clipId) ?? c.follow.clipId;
    if (isPictureClip(c)) for (const m of c.masks) if (m.follow) m.follow.clipId = map.get(m.follow.clipId) ?? m.follow.clipId;
  }
  return copies;
}

/** 字幕按时间切开文字：有逐词时间用逐词，否则按时长比例 */
function splitCaption(left: Clip, right: Clip, at: number, duration: number): void {
  if (left.type !== 'text' || right.type !== 'text' || !left.caption || !right.caption) return;
  const text = left.text.content;
  let cut = Math.round((text.length * at) / duration);
  const words = left.caption.words;
  if (words.length) {
    const count = words.filter((w) => (w.startMs + w.endMs) / 2 < at).length;
    // 逐词文本未必含空格标点，在原文中依次定位以保留原样
    cut = 0;
    for (const w of words.slice(0, count)) { const i = text.indexOf(w.text, cut); if (i >= 0) cut = i + w.text.length; }
    left.caption.words = words.slice(0, count);
    right.caption.words = right.caption.words.slice(count);
  }
  left.text.content = text.slice(0, cut).trim(); right.text.content = text.slice(cut).trim();
  left.text.runs = []; right.text.runs = [];
}

/** 在时间线时刻切开，左段保留原 ID，返回右段；时刻不在片段内部时返回 null。 */
export function splitAt(ctx: CommandContext, location: ClipLocation, atMs: number): Clip | null {
  const at = alignToFrame(atMs, ctx.fps);
  const track = location.track;
  const index = track.clips.findIndex((c) => c.id === location.clip.id);
  const left = track.clips[index]!;
  const local = at - left.startMs, duration = left.durationMs;
  if (local <= 0 || local >= duration) return null;
  const right = cloneClip(ctx, left);
  splitCaption(left, right, local, duration);
  setWindow(ctx, right, local, duration);
  setWindow(ctx, left, 0, local);
  if ('animations' in left && 'animations' in right) { left.animations.out = null; right.animations.in = null; }
  if (isTimedClip(left) && isTimedClip(right)) { left.audio.fadeOutMs = 0; right.audio.fadeInMs = 0; }
  if (isPictureClip(left)) left.transition = null;
  track.clips.splice(index + 1, 0, right);
  const cut = { atMs: at, right: track.clips[index + 1]! }, cuts = ctx.cuts.get(left.id);
  if (cuts) cuts.push(cut); else ctx.cuts.set(left.id, [cut]);
  return cut.right;
}

/** 片段切开后，原先在 atMs 这一刻的内容现在归哪一段。没切过则返回 null */
export function pieceAt(cuts: ReadonlyMap<string, readonly { atMs: number; right: Clip }[]>, clipId: string, atMs: number): { id: string; startMs: number } | null {
  let found: { id: string; startMs: number } | null = null;
  for (let id = clipId; ;) {
    const next = cuts.get(id)?.filter((c) => c.atMs <= atMs).reduce<{ atMs: number; right: Clip } | null>((a, b) => (a && a.atMs >= b.atMs ? a : b), null);
    if (!next) return found;
    found = { id: next.right.id, startMs: next.atMs };
    id = next.right.id;
  }
}
/** 画面与分离出去的声音在同一命令里一起切开后，右段声音归右段画面，「还原音频」才能各还各的 */
export function relinkDetached(ctx: CommandContext): void {
  for (const cuts of ctx.cuts.values()) for (const { atMs, right } of cuts) {
    if (right.type !== 'audio' || !right.detachedFrom) continue;
    const owner = pieceAt(ctx.cuts, right.detachedFrom, atMs);
    if (owner) right.detachedFrom = owner.id;
  }
}

/**
 * 剪掉若干时间段后，没有自身时间进程的片段（文字、贴纸、图片、滤镜、特效、调节）和动效整体缩短，不切成两段：切开会重播出入场，滤镜特效也会闪一下。
 * 字幕去掉剪口内的词，其余词随之提前。返回 false 表示已没有剩余；null 表示不适用，应照常切开。片段的开始时间由调用方处理。
 */
export function shortenAcross(ctx: CommandContext, clip: Clip, ranges: readonly (readonly [number, number])[]): boolean | null {
  // 动效中间剪一刀画面会跳，同样只缩短结尾
  const graphic = clip.type === 'video' && clip.freezeMs === null && Boolean(ctx.draft.assets[clip.assetId]?.graphic);
  if (isTimedClip(clip) && !graphic) return null;
  const { startMs } = clip, before = (ms: number) => ranges.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(ms, e) - s), 0), base = before(startMs);
  const left = clip.durationMs - (before(clipEnd(clip)) - base), map = (local: number) => Math.round(local - (before(startMs + local) - base));
  if (left === clip.durationMs) return true;
  if (left < frameMs(ctx) - 1) return false;
  if (clip.type === 'text' && clip.caption) {
    if (!clip.caption.words.length) return null;
    const words = plain(clip.caption.words), text = clip.text.content;
    let at = 0, copied = 0, content = '';
    const kept = words.filter((w) => {
      const middle = startMs + (w.startMs + w.endMs) / 2, drop = ranges.some(([s, e]) => middle >= s && middle < e), i = text.indexOf(w.text, at);
      if (i < 0) return !drop;
      at = i + w.text.length;
      if (drop) { content += text.slice(copied, i); at += /^[\s,，.。!！?？、;；:：…]*/.exec(text.slice(at))![0].length; copied = at; }
      return !drop;
    });
    if (!kept.length) return false;
    if (kept.length < words.length) { clip.text.content = (content + text.slice(copied)).trim(); clip.text.runs = []; }
    clip.caption.words = kept.map((w) => ({ ...w, startMs: map(w.startMs), endMs: map(w.endMs) }));
  }
  for (const path in clip.keyframes) {
    const frames = plain(clip.keyframes[path]!).map((k) => ({ ...k, timeMs: map(k.timeMs) }));
    clip.keyframes[path] = frames.filter((k, i) => frames[i + 1]?.timeMs !== k.timeMs);
  }
  if (graphic) setWindow(ctx, clip, 0, left); else clip.durationMs = left;
  return true;
}

/** 清空轨道上的一段时间，返回因此新切出的右侧片段 */
export function clearRange(ctx: CommandContext, track: Track, startMs: number, endMs: number): Clip[] {
  const created: Clip[] = [];
  for (const clip of [...track.clips]) {
    if (clip.startMs >= endMs) break;
    if (clipEnd(clip) <= startMs) continue;
    const location = { sequenceId: ROOT, track, trackIndex: 0, clip, index: 0 };
    let target: Clip = clip;
    if (clip.startMs < startMs) { const right = splitAt(ctx, location, startMs); if (!right) continue; target = right; }
    if (clipEnd(target) > endMs) { const rest = splitAt(ctx, { ...location, clip: target }, endMs); if (rest) created.push(rest); }
    track.clips.splice(track.clips.findIndex((c) => c.id === target.id), 1);
  }
  return created;
}

// ---------- 选择扩展 ----------

/** 加上联动（及可选的编组）成员，去重，保持原顺序在前 */
export function expandSelection(ctx: CommandContext, clipIds: readonly string[], options: { links?: boolean; groups?: boolean }, path = 'clipIds'): string[] {
  const out = new Set(clipIds), wanted = new Map<string, Set<string>>();
  clipIds.forEach((id, i) => {
    const { clip, sequenceId } = ctx.find(id, `${path}[${i}]`);
    for (const key of [options.links && clip.linkId, options.groups && clip.groupId]) if (key) wanted.set(sequenceId, (wanted.get(sequenceId) ?? new Set()).add(key));
  });
  for (const [sequenceId, keys] of wanted) for (const track of ctx.sequence(sequenceId).tracks) for (const c of track.clips) {
    if ((options.links && c.linkId && keys.has(c.linkId)) || (options.groups && c.groupId && keys.has(c.groupId))) out.add(c.id);
  }
  return [...out];
}

/** 按素材选区与速度得出对齐后的时间线时长 */
export const timelineDuration = (ctx: CommandContext, clip: TimedClip, startMs = clip.startMs): number =>
  alignedDuration(startMs, sourceToTimelineDuration(clip.source, clip.speed), ctx.fps);
