import { ROOT, isPictureClip, type Clip, type Draft, type Sequence, type Track } from '../schema/index.ts';
import { mainTrack } from '../scene.ts';
import { alignToFrame, alignedDuration, clipEnd, contains } from '../time.ts';
import type { CommandContext, Cut } from './context.ts';
import { createTrack, isFree, isMagnetic, moveTo, pieceAt } from './ops.ts';

export const allSequences = (draft: Draft): [string, Sequence][] =>
  [[ROOT, draft], ...Object.values(draft.compounds).map((c): [string, Sequence] => [c.id, c])];

/** 联动快照：命令执行前，各非主轨片段依附于哪个主轨片段 */
interface Attachment { clipId: string; startMs: number; anchorId: string; anchorStartMs: number; linked: boolean }
export type LinkageSnapshot = Map<string, Attachment[]>;

export function captureLinkage(draft: Draft): LinkageSnapshot {
  const out: LinkageSnapshot = new Map();
  for (const [id, sequence] of allSequences(draft)) {
    const main = mainTrack(sequence).clips;
    if (!main.length) continue;
    const byLink = new Map(main.filter((c) => c.linkId).map((c) => [c.linkId!, c]));
    const list: Attachment[] = [];
    for (const track of sequence.tracks) {
      if (track.main || track.locked) continue;
      let cursor = 0;
      for (const clip of track.clips) {
        const partner = clip.linkId ? byLink.get(clip.linkId) : undefined;
        let anchor = partner;
        if (!anchor && draft.settings.linkage) {
          while (cursor < main.length && clipEnd(main[cursor]!) <= clip.startMs) cursor++;
          const candidate = main[cursor];
          // 声音要整段落在主轨片段内才跟随，跨片段的背景音乐留在原位
          if (candidate && contains(candidate, clip.startMs) && (clip.type !== 'audio' || clipEnd(clip) <= clipEnd(candidate))) anchor = candidate;
        }
        if (anchor) list.push({ clipId: clip.id, startMs: clip.startMs, anchorId: anchor.id, anchorStartMs: anchor.startMs, linked: Boolean(partner) });
      }
    }
    if (list.length) out.set(id, list);
  }
  return out;
}

/** 在普通草稿上分步整理：每步先只读扫描，确有需要才开代理修改，因此大草稿上改一个属性也很快 */
type Edit = (mutate: (ctx: CommandContext) => void) => Draft;

function packMain(draft: Draft, edit: Edit): Draft {
  const { fps } = draft.canvas;
  if (!draft.settings.mainMagnetic) return draft;
  let cursor = 0;
  const packed = mainTrack(draft).clips.every((c) => { const ok = c.startMs === cursor && c.durationMs === alignedDuration(cursor, c.durationMs, fps); cursor = clipEnd(c); return ok; });
  if (packed) return draft;
  return edit((ctx) => {
    let at = 0;
    for (const clip of mainTrack(ctx.draft).clips) { moveTo(ctx, clip, at); at = clipEnd(clip); }
  });
}

function applyLinkage(draft: Draft, edit: Edit, linkage: LinkageSnapshot, beforePack: ReadonlyMap<string, number>, cuts: ReadonlyMap<string, readonly Cut[]>): Draft {
  const shifts = new Map<string, number>();
  for (const [id, sequence] of allSequences(draft)) {
    let attachments = linkage.get(id);
    if (!attachments) continue;
    // 主轨片段被切开时，落在切点之后的片段改为依附右段
    if (cuts.size) attachments = attachments.map((a) => { const piece = a.linked ? null : pieceAt(cuts, a.anchorId, a.startMs); return piece ? { ...a, anchorId: piece.id, anchorStartMs: piece.startMs } : a; });
    const anchors = new Map(mainTrack(sequence).clips.map((c) => [c.id, c.startMs]));
    if (attachments.every((a) => anchors.get(a.anchorId) === a.anchorStartMs && (beforePack.get(a.anchorId) ?? a.anchorStartMs) === a.anchorStartMs)) continue;
    const starts = new Map(sequence.tracks.filter((t) => !t.main).flatMap((t) => t.clips.map((c) => [c.id, c.startMs] as const)));
    for (const a of attachments) {
      const anchor = anchors.get(a.anchorId), start = starts.get(a.clipId);
      if (anchor === undefined || start === undefined) continue;
      // 联动片段：命令可能已同步处理过，只补上磁吸造成的位移；依附片段：命令没动过才跟随
      const delta = start === a.startMs ? anchor - a.anchorStartMs : a.linked ? anchor - (beforePack.get(a.anchorId) ?? anchor) : 0;
      if (delta) shifts.set(a.clipId, start + delta);
    }
  }
  if (!shifts.size) return draft;
  return edit((ctx) => {
    for (const [, sequence] of allSequences(ctx.draft)) for (const track of sequence.tracks) if (!track.main) for (const clip of track.clips) {
      const start = shifts.get(clip.id);
      if (start !== undefined) moveTo(ctx, clip, start);
    }
  });
}

/** 同轨重叠时，把后开始的片段移到相邻同类轨道，保证轨道内永不重叠 */
function resolveOverlaps(draft: Draft, edit: Edit): Draft {
  const broken = allSequences(draft).some(([, s]) => s.tracks.some((t) => !isMagnetic(draft, t) && t.clips.some((c, i) => i > 0 && c.startMs < clipEnd(t.clips[i - 1]!))));
  if (!broken) return draft;
  return edit((ctx) => {
    for (const [, sequence] of allSequences(ctx.draft)) for (const track of [...sequence.tracks]) {
      if (isMagnetic(ctx.draft, track)) continue;
      track.clips.sort((a, b) => a.startMs - b.startMs);
      let previous: Clip | undefined;
      const moved: Clip[] = [];
      for (const clip of track.clips) {
        if (previous && clip.startMs < clipEnd(previous)) moved.push(clip); else previous = clip;
      }
      for (const clip of moved) {
        track.clips.splice(track.clips.findIndex((c) => c.id === clip.id), 1);
        const at = sequence.tracks.findIndex((t) => t.id === track.id);
        const target = sequence.tracks.slice(at + 1).find((t) => t.type === track.type && !t.main && !t.locked && isFree(t, clip.startMs, clipEnd(clip)))
          ?? createTrack(ctx, sequence, track.type, track.type === 'audio' ? at : at + 1);
        let i = target.clips.findIndex((c) => c.startMs > clip.startMs);
        if (i < 0) i = target.clips.length;
        target.clips.splice(i, 0, clip);
      }
    }
  });
}

function fixTransitions(draft: Draft, edit: Edit): Draft {
  /** 需要改成的时长，0 表示删除 */
  const fixes = new Map<string, number>();
  for (const [, sequence] of allSequences(draft)) for (const track of sequence.tracks) {
    if (track.type !== 'video') continue;
    track.clips.forEach((clip, i) => {
      if (!isPictureClip(clip) || !clip.transition) return;
      const next = track.clips[i + 1];
      const limit = next && clipEnd(clip) === next.startMs ? Math.min(clip.durationMs, next.durationMs) : 0;
      if (limit < 2000 / draft.canvas.fps) fixes.set(clip.id, 0);
      else if (clip.transition.durationMs > limit) fixes.set(clip.id, limit);
    });
  }
  if (!fixes.size) return draft;
  return edit((ctx) => {
    for (const [, sequence] of allSequences(ctx.draft)) for (const track of sequence.tracks) for (const clip of track.clips) {
      const fix = fixes.get(clip.id);
      if (fix === undefined || !isPictureClip(clip) || !clip.transition) continue;
      if (fix) clip.transition.durationMs = fix; else clip.transition = null;
    }
  });
}

/** 每条影响时间的命令之后执行。produce 由执行器提供，在当前草稿上开代理。 */
export function normalize(draft: Draft, linkage: LinkageSnapshot | null, cuts: ReadonlyMap<string, readonly Cut[]>, produce: (draft: Draft, mutate: (ctx: CommandContext) => void) => Draft): Draft {
  let current = draft;
  const edit: Edit = (mutate) => (current = produce(current, mutate));
  const beforePack = new Map(allSequences(current).flatMap(([, s]) => mainTrack(s).clips.map((c) => [c.id, c.startMs] as const)));
  current = packMain(current, edit);
  if (linkage) current = applyLinkage(current, edit, linkage, beforePack, cuts);
  current = resolveOverlaps(current, edit);
  return fixTransitions(current, edit);
}

/** 有内容的轨道 ID */
export const usedTracks = (draft: Draft): string[] => allSequences(draft).flatMap(([, s]) => s.tracks.filter((t) => t.clips.length).map((t) => t.id));

/** 整批命令之后执行：清掉曾有内容（hadClips）而被清空的轨道、无人引用的复合内容、落单的联动与编组标记 */
export function cleanup(draft: Draft, before: Draft, hadClips: ReadonlySet<string>, produce: (draft: Draft, mutate: (ctx: CommandContext) => void) => Draft): Draft {
  if (draft.tracks === before.tracks && draft.compounds === before.compounds) return draft;
  const emptied = new Set(allSequences(draft).flatMap(([, s]) => s.tracks.filter((t) => !t.main && !t.clips.length && hadClips.has(t.id)).map((t) => t.id)));
  // 从主时间线出发标记仍被引用的复合内容
  const alive = new Set<string>();
  const mark = (tracks: Track[]) => {
    for (const t of tracks) for (const c of t.clips) {
      if (c.type === 'compound' && !alive.has(c.compoundId)) { alive.add(c.compoundId); const inner = draft.compounds[c.compoundId]; if (inner) mark(inner.tracks); }
    }
  };
  mark(draft.tracks);
  const orphans = Object.keys(draft.compounds).filter((id) => !alive.has(id));
  const lonely = new Set<string>();
  for (const [, sequence] of allSequences(draft)) {
    const count = new Map<string, number>();
    for (const t of sequence.tracks) for (const c of t.clips) for (const id of [c.linkId, c.groupId]) if (id) count.set(id, (count.get(id) ?? 0) + 1);
    for (const [id, n] of count) if (n === 1) lonely.add(id);
  }
  if (!emptied.size && !orphans.length && !lonely.size) return draft;
  return produce(draft, (ctx) => {
    for (const id of orphans) delete ctx.draft.compounds[id];
    for (const [, sequence] of allSequences(ctx.draft)) {
      if (sequence.tracks.some((t) => emptied.has(t.id))) sequence.tracks = sequence.tracks.filter((t) => !emptied.has(t.id));
      if (lonely.size) for (const track of sequence.tracks) for (const c of track.clips) {
        if (c.linkId && lonely.has(c.linkId)) c.linkId = null;
        if (c.groupId && lonely.has(c.groupId)) c.groupId = null;
      }
    }
  });
}

/** 草稿约束检查，返回第一个问题。用于执行后自检与加载外部草稿。 */
export function checkInvariants(draft: Draft): string | null {
  for (const id in draft.motions) { const m = draft.motions[id]!; if (m.id !== id || !draft.assets[m.assetId]) return `运动数据 ${id} 引用了不存在的素材`; }
  const ids = new Set<string>();
  const unique = (id: string) => { if (ids.has(id)) return false; ids.add(id); return true; };
  for (const [id, sequence] of allSequences(draft)) {
    const mains = sequence.tracks.filter((t) => t.main);
    if (mains.length !== 1 || mains[0]!.type !== 'video') return `时间线 ${id} 必须恰有一条 video 主轨`;
    const mainIndex = sequence.tracks.indexOf(mains[0]!);
    for (let i = 0; i < sequence.tracks.length; i++) {
      const track = sequence.tracks[i]!;
      if (!unique(track.id)) return `轨道 ID ${track.id} 重复`;
      if ((track.type === 'audio') !== (i < mainIndex)) return `轨道 ${track.id} 顺序错误：audio 轨必须在主轨之下，其余在其上`;
      let end = 0;
      for (const clip of track.clips) {
        if (!unique(clip.id)) return `片段 ID ${clip.id} 重复`;
        if (clip.startMs < end) return `轨道 ${track.id} 中 ${clip.id} 与前一片段重叠`;
        if (alignToFrame(clip.startMs, draft.canvas.fps) !== clip.startMs || alignToFrame(clipEnd(clip), draft.canvas.fps) !== clipEnd(clip)) return `片段 ${clip.id} 未对齐到帧`;
        if ('assetId' in clip && !draft.assets[clip.assetId]) return `片段 ${clip.id} 引用了不存在的素材 ${clip.assetId}`;
        if (clip.type === 'compound' && !draft.compounds[clip.compoundId]) return `片段 ${clip.id} 引用了不存在的复合内容`;
        end = clipEnd(clip);
      }
    }
  }
  return null;
}
