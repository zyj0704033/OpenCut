import { z } from 'zod';
import {
  AssetSchema, ClipSchema, CompoundSchema, Id, MAX_RATE, MIN_RATE, MotionSchema, Ms, ParamsSchema, ROOT, TRACK_TYPES,
  isPictureClip, isTimedClip, isVisualClip, trackTypeForClip,
  type Asset, type AudioClip, type Clip, type Compound, type Draft, type Follow, type GraphicParam, type Speed, type TimedClip, type Track,
} from '../schema/index.ts';
import { defaultParams } from '../catalog/types.ts';
import { DEFAULT_DURATION_MS, makeClip } from '../factory.ts';
import { mainTrack, type ClipLocation } from '../scene.ts';
import { clipBeats } from '../beats.ts';
import { alignToFrame, alignedDuration, clipEnd, clipToSourceTime, contains, sourceToClipTime, sourceToTimelineDuration } from '../time.ts';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { allSequences } from './normalize.ts';
import {
  assertAccepts, clone, cloneClip, cloneSet, createTrack, detach, detachAll, expandSelection, frameMs, isFree, isMagnetic, magneticIndex, moveTo, placeClip, plain, pushRight,
  setWindow, shortenAcross, sourceLimit, splitAt, timelineDuration, trimBounds, clearRange, type PlaceOptions,
} from './ops.ts';
import { fitCanvasToAsset, usesAsset } from './project.ts';
import { TextInput, applyTextInput, textBody } from './text-input.ts';

const SequenceId = Id.default(ROOT).describe('时间线：root 为主时间线，或复合片段内容 ID');
const Conflict = z.enum(['newTrack', 'push', 'overwrite', 'error']).default('newTrack')
  .describe('位置被占用时：newTrack 换到空闲或新建轨道；push 把后面的片段右推；overwrite 覆盖；error 报错。磁吸主轨总是插入');
/** 新建片段的公共放置参数 */
const placement = {
  atMs: Ms.optional().describe('时间线起点'),
  trackId: z.string().optional().describe('轨道 ID，或 "new" 新建轨道；缺省自动选择'),
  newTrackIndex: z.number().int().min(0).optional().describe('trackId=new 时新轨道的位置（从下往上）'),
  conflict: Conflict,
  sequenceId: SequenceId,
};
type Placement = { atMs?: number | undefined; trackId?: string | undefined; newTrackIndex?: number | undefined; conflict: PlaceOptions['conflict']; sequenceId: string };

const placeOptions = (p: Placement, index?: number): PlaceOptions => ({
  conflict: p.conflict!, ...(p.trackId !== undefined ? { trackId: p.trackId } : {}),
  ...(p.newTrackIndex !== undefined ? { newTrackIndex: p.newTrackIndex } : {}), ...(index !== undefined ? { index } : {}),
});
function add(ctx: CommandContext, clip: Clip, p: Placement, index?: number) {
  const track = placeClip(ctx, ctx.sequence(p.sequenceId), clip, p.atMs ?? 0, placeOptions(p, index));
  return { clipId: clip.id, trackId: track.id };
}

const duration = (value: number | undefined, fallback: number) => value ?? fallback;

function speedFrom(ctx: CommandContext, clip: TimedClip, p: { rate?: number | undefined; durationMs?: number | undefined; presetId?: string | undefined; points?: { x: number; rate: number }[] | undefined }): Speed {
  const { startMs, durationMs } = clip.source;
  if (p.rate !== undefined) return { mode: 'constant', rate: p.rate };
  if (p.durationMs !== undefined) return { mode: 'constant', rate: Math.min(MAX_RATE, Math.max(MIN_RATE, durationMs / p.durationMs)) };
  const points = p.points ?? ctx.resource('speedCurve', p.presetId!, 'presetId').points;
  // 倒放时曲线仍按观看顺序理解：x=0 是片段开头
  const at = (x: number) => startMs + durationMs * (clip.reversed ? 1 - x : x);
  return { mode: 'curve', presetId: p.presetId ?? null, points: points.map((q) => ({ sourceMs: at(q.x), rate: q.rate })).sort((a, b) => a.sourceMs - b.sourceMs) };
}

/** 关键帧随素材内容重新定位 */
function remapKeyframes(clip: Clip, map: (localMs: number) => number): void {
  for (const path in clip.keyframes) {
    for (const k of clip.keyframes[path]!) k.timeMs = Math.round(map(k.timeMs));
    clip.keyframes[path]!.sort((a, b) => a.timeMs - b.timeMs);
  }
}

// ---------- 剪贴板 ----------

export const ClipboardSchema = z.object({
  /** 相对最早片段的开始时间存放 */
  items: z.array(z.object({ clip: ClipSchema, main: z.boolean(), trackType: z.enum(TRACK_TYPES), trackOrder: z.number().int() })).min(1),
  assets: z.record(z.string(), AssetSchema),
  compounds: z.record(z.string(), CompoundSchema),
  /** 所带素材的运动数据，防抖与跟随粘贴到别的草稿后仍有效 */
  motions: z.record(z.string(), MotionSchema).default({}),
  /** 动效的时刻所对应的口播素材，粘贴到别的草稿时据此找到同一份 */
  anchors: z.record(z.string(), AssetSchema.shape.source).default({}),
});
export type Clipboard = z.infer<typeof ClipboardSchema>;

/** 片段及其蒙版上的跟随设置 */
export function forEachFollow(clip: Clip, visit: (f: Follow) => void): void {
  if (isVisualClip(clip) && clip.follow) visit(clip.follow);
  if (isPictureClip(clip)) for (const m of clip.masks) if (m.follow) visit(m.follow);
}

/** 复制选中片段（含所需素材与复合内容），可跨草稿粘贴。没有可复制内容时返回 null。 */
export function copyClips(draft: Draft, clipIds: readonly string[]): Clipboard | null {
  const wanted = new Set(clipIds), found: ClipLocation[] = [];
  for (const [sequenceId, { tracks }] of allSequences(draft)) tracks.forEach((track, trackIndex) => track.clips.forEach((clip, index) => { if (wanted.has(clip.id)) found.push({ sequenceId, track, trackIndex, clip, index }); }));
  if (!found.length) return null;
  const origin = Math.min(...found.map((f) => f.clip.startMs));
  const assets: Clipboard['assets'] = {}, compounds: Clipboard['compounds'] = {};
  const gather = (clip: Clip) => {
    const use = (id: string | undefined) => { const a = id === undefined ? undefined : draft.assets[id]; if (a) assets[a.id] = a; };
    if ('assetId' in clip) use(clip.assetId);
    if ('color' in clip) use(clip.color?.lut?.assetId);
    if ('background' in clip && clip.background?.type === 'image') use(clip.background.assetId);
    if (clip.type === 'text') use(clip.text.style.fontId);
    if (clip.type === 'compound' && !compounds[clip.compoundId]) {
      const inner = draft.compounds[clip.compoundId]!;
      compounds[inner.id] = inner;
      inner.tracks.forEach((t) => t.clips.forEach(gather));
    }
  };
  found.forEach((f) => gather(f.clip));
  const used = new Set<string>();
  const uses = (clip: Clip) => { forEachFollow(clip, (f) => used.add(f.motionId)); if (clip.type === 'compound') compounds[clip.compoundId]?.tracks.forEach((t) => t.clips.forEach(uses)); };
  found.forEach((f) => uses(f.clip));
  const motions = Object.fromEntries(Object.entries(draft.motions).filter(([id, m]) => assets[m.assetId] && (m.kind === 'camera' || used.has(id))));
  const anchors: Clipboard['anchors'] = {};
  for (const a of Object.values(assets)) for (const p of a.graphic?.params ?? []) { const host = p.anchor && draft.assets[p.anchor.assetId]; if (host) anchors[host.id] = host.source; }
  return {
    assets, compounds, motions, anchors,
    items: found.sort((a, b) => a.trackIndex - b.trackIndex || a.clip.startMs - b.clip.startMs)
      .map((f) => ({ clip: { ...f.clip, startMs: f.clip.startMs - origin }, main: f.track.main, trackType: f.track.type, trackOrder: f.trackIndex })),
  };
}

function paste(ctx: CommandContext, board: Clipboard, atMs: number, sequenceId: string, toMain: boolean): string[] {
  const sequence = ctx.sequence(sequenceId);
  const assetIds = new Map<string, string>();
  // 时刻所对应的口播素材在这份草稿里可能是另一个编号，也可能没有
  const rebase = (p: GraphicParam): GraphicParam => {
    if (!p.anchor) return p;
    const { anchor, ...rest } = p, source = JSON.stringify(board.anchors?.[anchor.assetId]), host = Object.values(ctx.draft.assets).find((a) => JSON.stringify(a.source) === source);
    return host ? { ...rest, anchor: { ...anchor, assetId: host.id } } : rest;
  };
  for (const from of Object.values(board.assets)) {
    // 先换成这份草稿里的编号再比较，重复粘贴时才认得出是同一份
    const asset = from.graphic ? { ...from, graphic: { ...from.graphic, params: from.graphic.params.map(rebase) } } : from;
    const key = JSON.stringify(asset.source), graphics = [from, asset].map((a) => JSON.stringify(a.graphic)), equal = (a: Asset | undefined) => a !== undefined && JSON.stringify(a.source) === key && graphics.includes(JSON.stringify(a.graphic));
    const own = ctx.draft.assets[asset.id], same = equal(own) ? own : Object.values(ctx.draft.assets).find(equal);
    if (same) { assetIds.set(asset.id, same.id); continue; }
    const id = ctx.newId('asset');
    ctx.draft.assets[id] = { ...asset, id };
    assetIds.set(asset.id, id);
  }
  // 同一草稿内粘贴时数据已在，跨草稿时一并带入
  const motionIds = new Map<string, string>();
  for (const m of Object.values(board.motions ?? {})) {
    const assetId = assetIds.get(m.assetId);
    if (!assetId) continue;
    const same = Object.values(ctx.draft.motions).find((x) => x.assetId === assetId && x.kind === m.kind && x.startMs === m.startMs && x.data === m.data);
    const id = same?.id ?? ctx.newId('motion');
    if (!same) ctx.draft.motions[id] = { ...m, id, assetId };
    motionIds.set(m.id, id);
  }
  // 剪贴板内的复合内容先以临时 ID 放入草稿，克隆片段时会再复制一份，临时内容随后清理
  const temporary = new Map<string, string>();
  for (const id of Object.keys(board.compounds)) temporary.set(id, ctx.newId('compound'));
  const relink = (clip: Clip): Clip => {
    const c = JSON.parse(JSON.stringify(clip)) as Clip;
    const swap = (id: string) => assetIds.get(id) ?? id;
    if ('assetId' in c) c.assetId = swap(c.assetId);
    if ('color' in c && c.color?.lut) c.color.lut.assetId = swap(c.color.lut.assetId);
    if ('background' in c && c.background?.type === 'image') c.background.assetId = swap(c.background.assetId);
    if (c.type === 'text') c.text.style.fontId = swap(c.text.style.fontId);
    forEachFollow(c, (f) => { f.motionId = motionIds.get(f.motionId) ?? f.motionId; });
    if (c.type === 'compound') c.compoundId = temporary.get(c.compoundId) ?? c.compoundId;
    return c;
  };
  for (const [id, inner] of Object.entries(board.compounds)) {
    const next = temporary.get(id)!;
    ctx.draft.compounds[next] = { ...(inner as Compound), id: next, tracks: inner.tracks.map((t) => ({ ...t, clips: t.clips.map(relink) })) };
  }
  const copies = cloneSet(ctx, board.items.map((i) => relink(i.clip)));
  for (const id of temporary.values()) delete ctx.draft.compounds[id];

  const targets = new Map<number, string>();
  const main = mainTrack(sequence);
  let mainIndex = magneticIndex(main, atMs);
  copies.forEach((clip, i) => {
    const item = board.items[i]!;
    const start = atMs + item.clip.startMs;
    if (item.main && toMain && !main.locked) {
      placeClip(ctx, sequence, clip, start, isMagnetic(ctx.draft, main) ? { trackId: 'main', index: mainIndex++ } : { trackId: 'main', conflict: 'push' });
      return;
    }
    // 原来同轨的片段粘贴后仍尽量同轨
    const trackId = targets.get(item.trackOrder);
    const track = placeClip(ctx, sequence, clip, start, trackId === undefined ? {} : { trackId });
    targets.set(item.trackOrder, track.id);
  });
  return copies.map((c) => c.id);
}

export const clipCommands = [
  // ---------- 添加 ----------
  defineCommand({
    name: 'add_clip', title: '添加素材到时间线',
    description: '把视频、图片或音频素材放到时间线。视频和图片默认进主轨：给 atMs 则插入到该处最近的片段边界，不给则追加到末尾；trackId 传其他视频轨、"overlay"（自动选画中画轨）或 "new" 则作为画中画。音频放到音频轨。内置音乐、音效直接把资源 ID 写在 assetId。',
    params: z.object({
      assetId: Id.describe('素材 ID，或 music_ / sfx_ 开头的资源 ID'), ...placement, trackId: z.string().optional().describe('轨道 ID、"main"、"overlay" 或 "new"'),
      index: z.number().int().min(0).optional().describe('主轨磁吸时插入为第几段（从 0 起），优先于 atMs'),
      sourceStartMs: Ms.optional().describe('素材入点'), sourceEndMs: Ms.optional().describe('素材出点'),
      durationMs: Ms.min(1).optional().describe('图片时长，或限制视频/音频取用的时长'),
    }),
    execute(ctx, p) {
      const asset = ctx.playable(p.assetId);
      const id = ctx.newId('clip');
      let clip: Clip;
      if (asset.type === 'image') clip = makeClip({ id, type: 'image', assetId: asset.id, startMs: 0, durationMs: duration(p.durationMs, asset.durationMs || DEFAULT_DURATION_MS.image) });
      else if (asset.type === 'video' || asset.type === 'audio') {
        const from = p.sourceStartMs ?? 0, to = Math.min(p.sourceEndMs ?? asset.durationMs, p.durationMs !== undefined ? from + p.durationMs : Infinity, asset.durationMs);
        if (to <= from) ctx.fail('OUT_OF_RANGE', `素材区间无效：${from}-${to}ms，素材总长 ${asset.durationMs}ms`, 'sourceStartMs', 'sourceStartMs 应小于 sourceEndMs，且都在素材时长内');
        clip = makeClip({ id, type: asset.type, assetId: asset.id, startMs: 0, durationMs: to - from, source: { startMs: from, durationMs: to - from } });
      } else return ctx.fail('TYPE_MISMATCH', `${asset.id} 是${asset.type === 'lut' ? ' LUT' : '字体'}，不能直接放到时间线`, 'assetId');
      const sequence = ctx.sequence(p.sequenceId);
      const main = mainTrack(sequence);
      const trackId = p.trackId === 'overlay' ? undefined : p.trackId ?? (asset.type === 'audio' ? undefined : 'main');
      if (trackId === 'main' || trackId === main.id) {
        assertAccepts(ctx, main, clip, 'trackId');
        if (!main.clips.length && asset.type !== 'audio') fitCanvasToAsset(ctx.draft, asset);
        const last = main.clips[main.clips.length - 1];
        const magnetic = isMagnetic(ctx.draft, main);
        return add(ctx, clip, { ...p, trackId: 'main', atMs: p.atMs ?? (last ? clipEnd(last) : 0), conflict: magnetic || p.conflict !== 'newTrack' ? p.conflict : 'push' },
          p.index ?? (p.atMs === undefined ? main.clips.length : undefined));
      }
      return add(ctx, clip, { ...p, trackId });
    },
  }),
  defineCommand({
    name: 'add_text', title: '添加文字',
    description: '添加文字片段，可直接套用花字预设或文字模板。批量添加带时间的对白字幕请用 add_captions。',
    params: TextInput.extend({ ...placement, durationMs: Ms.min(1).optional() }),
    execute(ctx, p) {
      const body = textBody(ctx, p);
      const template = body.template && ctx.catalog.getOf('textTemplate', body.template.resourceId);
      const clip = makeClip({ id: ctx.newId('clip'), type: 'text', startMs: 0, durationMs: duration(p.durationMs, template?.defaultDurationMs ?? DEFAULT_DURATION_MS.text), text: body });
      applyTextInput(clip, p);
      return add(ctx, clip, p);
    },
  }),
  defineCommand({
    name: 'add_sticker', title: '添加贴纸',
    description: '添加贴纸片段。resourceId 为 kind=sticker 的资源。',
    params: z.object({ resourceId: Id, ...placement, durationMs: Ms.min(1).default(DEFAULT_DURATION_MS.sticker), params: ParamsSchema.default({}), x: z.number().optional(), y: z.number().optional(), scale: z.number().min(0.01).max(50).optional(), rotation: z.number().optional() }),
    execute(ctx, p) {
      const resource = ctx.resource('sticker', p.resourceId);
      const clip = makeClip({ id: ctx.newId('clip'), type: 'sticker', resourceId: resource.id, startMs: 0, durationMs: p.durationMs, params: { ...defaultParams(resource), ...ctx.params(resource.params, p.params) } });
      for (const key of ['x', 'y', 'scale', 'rotation'] as const) if (p[key] !== undefined) clip.transform[key] = p[key];
      return add(ctx, clip, p);
    },
  }),
  defineCommand({
    name: 'add_effect_clip', title: '添加特效片段',
    description: '在特效轨添加一段特效，作用于其下方所有画面。只想作用于单个片段请用 add_effect。',
    params: z.object({ resourceId: Id, ...placement, durationMs: Ms.min(1).default(DEFAULT_DURATION_MS.effect), params: ParamsSchema.default({}) }),
    execute(ctx, p) {
      const resource = ctx.resource('effect', p.resourceId);
      return add(ctx, makeClip({ id: ctx.newId('clip'), type: 'effect', resourceId: resource.id, startMs: 0, durationMs: p.durationMs, params: { ...defaultParams(resource), ...ctx.params(resource.params, p.params) } }), p);
    },
  }),
  defineCommand({
    name: 'add_filter_clip', title: '添加滤镜片段',
    description: '在滤镜轨添加一段滤镜，作用于其下方所有画面。只想作用于单个片段请用 set_filter。',
    params: z.object({ resourceId: Id, intensity: z.number().min(0).max(1).default(1), ...placement, durationMs: Ms.min(1).default(DEFAULT_DURATION_MS.filter) }),
    execute(ctx, p) {
      ctx.resource('filter', p.resourceId);
      return add(ctx, makeClip({ id: ctx.newId('clip'), type: 'filter', resourceId: p.resourceId, intensity: p.intensity, startMs: 0, durationMs: p.durationMs }), p);
    },
  }),
  defineCommand({
    name: 'add_adjustment_clip', title: '添加调节片段',
    description: '在调节轨添加一段调节层，作用于其下方所有画面。随后用 set_properties（color.*）或 set_color 调色。',
    params: z.object({ ...placement, durationMs: Ms.min(1).default(DEFAULT_DURATION_MS.adjustment) }),
    execute: (ctx, p) => add(ctx, makeClip({ id: ctx.newId('clip'), type: 'adjustment', startMs: 0, durationMs: p.durationMs }), p),
  }),

  // ---------- 时间编辑 ----------
  defineCommand({
    name: 'move_clips', title: '移动片段',
    description: '移动一个或多个片段到新的时间和轨道。在磁吸主轨上移动即重新排序：插入到 startMs 对应的位置，或用 index 指定顺序。联动片段默认随同平移。',
    params: z.object({
      moves: z.array(z.object({
        clipId: Id, startMs: Ms.optional().describe('新起点，缺省不变'),
        trackId: z.string().optional().describe('目标轨道 ID、"main" 或 "new"；缺省留在原轨'),
        index: z.number().int().min(0).optional().describe('仅磁吸主轨：放到第几段'),
      })).min(1),
      newTrackIndex: z.number().int().min(0).optional().describe('trackId=new 时新轨道的位置，本次移动中同类型的片段共用这条新轨'),
      conflict: Conflict, includeLinked: z.boolean().default(true),
    }),
    execute(ctx, p) {
      const plan = p.moves.map((m, i) => {
        const at = ctx.edit(m.clipId, `moves[${i}].clipId`);
        return { ...m, sequenceId: at.sequenceId, fromTrack: at.track.id, wasMain: at.track.main, from: at.clip.startMs, start: m.startMs ?? at.clip.startMs, path: `moves[${i}].trackId` };
      });
      if (new Set(plan.map((m) => m.sequenceId)).size > 1) ctx.fail('INVALID_PARAMS', '一次只能移动同一时间线内的片段', 'moves');
      const sequence = ctx.sequence(plan[0]!.sequenceId, 'moves[0].clipId');
      const planned = new Set(plan.map((m) => m.clipId));
      if (planned.size < plan.length) ctx.fail('INVALID_PARAMS', '同一片段在 moves 中出现了两次', 'moves', '每个片段只写一条');
      if (p.includeLinked) for (const m of [...plan]) {
        if (!ctx.find(m.clipId).clip.linkId) continue;
        for (const id of expandSelection(ctx, [m.clipId], { links: true })) {
          if (planned.has(id)) continue;
          const at = ctx.find(id);
          if (at.track.locked) continue;
          const { trackId: _t, index: _i, ...rest } = m;
          planned.add(id);
          plan.push({ ...rest, clipId: id, fromTrack: at.track.id, wasMain: at.track.main, from: at.clip.startMs, start: Math.max(0, at.clip.startMs + m.start - m.from) });
        }
      }
      // 先全部取下再依次放置，互换位置不会冲突
      const taken = detachAll(ctx, plan.map((m) => m.clipId));
      const main = mainTrack(sequence);
      let magnetCursor: number | null = null;
      const fresh = new Map<string, string>();
      const ordered = [...plan].sort((a, b) => a.start - b.start);
      const result: { clipId: string; trackId: string }[] = [];
      const goesMain = (m: (typeof plan)[number]) => m.trackId === 'main' || m.trackId === main.id || (m.trackId === undefined && m.wasMain);
      if (isMagnetic(ctx.draft, main)) {
        // 插入点按移走片段之后的紧凑排列计算
        let cursor = 0;
        for (const c of main.clips) { moveTo(ctx, c, cursor); cursor = clipEnd(c); }
        const first = ordered.find(goesMain);
        if (first) magnetCursor = Math.min(first.index ?? magneticIndex(main, first.start), main.clips.length);
      }
      for (const m of ordered) {
        const clip = taken.get(m.clipId)!;
        let options: PlaceOptions;
        if (goesMain(m)) {
          options = magnetCursor === null ? { trackId: 'main', conflict: p.conflict === 'newTrack' ? 'push' : p.conflict, path: m.path } : { trackId: 'main', index: magnetCursor++, path: m.path };
        } else if (m.trackId === 'new') {
          const type = trackTypeForClip(clip.type);
          if (!fresh.has(type)) fresh.set(type, createTrack(ctx, sequence, type, p.newTrackIndex).id);
          options = { trackId: fresh.get(type)!, conflict: p.conflict, path: m.path };
        } else options = { trackId: m.trackId ?? m.fromTrack, conflict: p.conflict, path: m.path };
        // 离开主轨后不再有相邻片段，转场由规范化步骤清理
        const track = placeClip(ctx, sequence, clip, m.start, options);
        result.push({ clipId: clip.id, trackId: track.id });
      }
      return { moved: result };
    },
  }),
  defineCommand({
    name: 'split_clips', title: '分割',
    description: '在时间线 atMs 处切开片段。不给 clipIds 则切开该时刻所有未锁定轨道上的片段。左段保留原 ID，右段为新 ID。联动片段会同时切开。',
    params: z.object({ clipIds: z.array(Id).min(1).optional(), atMs: Ms, includeLinked: z.boolean().default(true), sequenceId: SequenceId }),
    execute(ctx, p) {
      const ids = p.clipIds
        ? (p.includeLinked ? expandSelection(ctx, p.clipIds, { links: true }) : p.clipIds)
        : ctx.sequence(p.sequenceId).tracks.filter((t) => !t.locked).flatMap((t) => t.clips.filter((c) => contains(c, p.atMs)).map((c) => c.id));
      const requested = new Set(p.clipIds ?? []);
      const links = new Map<string, string>();
      const splits: { leftId: string; rightId: string }[] = [];
      for (const id of ids) {
        const location = requested.has(id) ? ctx.edit(id, 'clipIds') : ctx.find(id);
        if (location.track.locked) continue;
        const right = splitAt(ctx, location, p.atMs);
        if (!right) {
          if (requested.has(id)) ctx.fail('OUT_OF_RANGE', `${p.atMs}ms 不在片段 ${id} 内部（${location.clip.startMs}-${clipEnd(location.clip)}ms）`, 'atMs', '选择片段首尾之间的时刻');
          continue;
        }
        if (right.linkId) {
          if (!links.has(right.linkId)) links.set(right.linkId, ctx.newId('link'));
          right.linkId = links.get(right.linkId)!;
        }
        splits.push({ leftId: id, rightId: right.id });
      }
      if (!splits.length) ctx.fail('NO_CHANGE', `${p.atMs}ms 处没有可分割的片段`, 'atMs');
      return { splits };
    },
  }),
  defineCommand({
    name: 'trim_clip', title: '裁剪片段',
    description: '拖动片段左右边缘：startMs/endMs 为裁剪后边缘在时间线上的位置（以裁剪前的时间线为准）。可向外延长，自动限制在素材余量和相邻片段之内，返回实际结果。磁吸主轨会自动补位；其他轨道传 ripple=true 时后续片段同步移动。',
    params: z.object({ clipId: Id, startMs: SignedStart(), endMs: Ms.optional(), ripple: z.boolean().default(false), includeLinked: z.boolean().default(true) }),
    execute(ctx, p) {
      const { clip, track } = ctx.edit(p.clipId);
      if (p.startMs === undefined && p.endMs === undefined) ctx.fail('INVALID_PARAMS', '至少给出 startMs 或 endMs', 'startMs');
      const oldStart = clip.startMs, oldEnd = clipEnd(clip);
      const group = [{ clip, track }];
      if (p.includeLinked && clip.linkId) for (const id of expandSelection(ctx, [clip.id], { links: true })) {
        if (id === clip.id) continue;
        const other = ctx.find(id);
        // 仅边缘对齐的联动片段同步裁剪
        const same = (p.startMs === undefined || Math.abs(other.clip.startMs - oldStart) <= 1) && (p.endMs === undefined || Math.abs(clipEnd(other.clip) - oldEnd) <= 1);
        if (same && !other.track.locked) group.push({ clip: other.clip, track: other.track });
      }
      // 以时间线时刻计算新边缘；磁吸主轨首段向左延长时 start 可为负
      const wantStart = p.startMs === undefined ? oldStart : p.startMs < 0 ? p.startMs : alignToFrame(p.startMs, ctx.fps);
      const wantEnd = p.endMs === undefined ? oldEnd : alignToFrame(p.endMs, ctx.fps);
      let start = wantStart, end = wantEnd;
      for (const g of group) {
        const [lo, hi] = trimBounds(ctx, g.clip);
        const index = g.track.clips.findIndex((c) => c.id === g.clip.id);
        const free = isMagnetic(ctx.draft, g.track) || p.ripple;
        const previous = g.track.clips[index - 1], next = g.track.clips[index + 1];
        if (p.startMs !== undefined) start = Math.max(start, Math.ceil(g.clip.startMs + lo - 0.5), free ? -Infinity : previous ? clipEnd(previous) : 0);
        if (p.endMs !== undefined) end = Math.min(end, Math.floor(g.clip.startMs + hi + 0.5), free || !next ? Infinity : next.startMs);
      }
      const minimum = frameMs(ctx);
      if (end - start < minimum) { if (p.endMs === undefined) start = end - minimum; else end = start + minimum; }
      if (p.startMs !== undefined && start >= 0) start = alignToFrame(start, ctx.fps);
      if (p.endMs !== undefined) end = alignToFrame(end, ctx.fps);
      for (const g of group) {
        const before = { startMs: g.clip.startMs, endMs: clipEnd(g.clip) };
        const from = p.startMs === undefined ? 0 : start - before.startMs, to = (p.endMs === undefined ? before.endMs : end) - before.startMs;
        setWindow(ctx, g.clip, from, to);
        if (p.ripple && !isMagnetic(ctx.draft, g.track)) {
          // 波纹：左边缘裁剪后片段仍从原位开始，后续片段整体跟随
          moveTo(ctx, g.clip, before.startMs);
          const delta = to - from - (before.endMs - before.startMs);
          const index = g.track.clips.findIndex((c) => c.id === g.clip.id);
          for (const later of g.track.clips.slice(index + 1)) moveTo(ctx, later, later.startMs + delta);
        } else moveTo(ctx, g.clip, g.clip.startMs);
      }
      return { startMs: start, endMs: end, limited: start !== wantStart || end !== wantEnd };
    },
  }),
  defineCommand({
    name: 'slip_clip', title: '滑移素材内容',
    description: '片段位置和时长不变，只移动其取用的素材区间。deltaMs 为素材毫秒，正数取更靠后的内容。取用同一素材的联动片段（如分离出的声音）一起滑移，声画保持同步。',
    params: z.object({ clipId: Id, deltaMs: z.number().int(), includeLinked: z.boolean().default(true) }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      const timed = ctx.expect(clip, isTimedClip, '滑移');
      const group: TimedClip[] = [timed];
      if (p.includeLinked && timed.linkId) for (const id of expandSelection(ctx, [timed.id], { links: true })) {
        const other = ctx.find(id);
        if (id !== timed.id && !other.track.locked && isTimedClip(other.clip) && 'assetId' in timed && 'assetId' in other.clip && other.clip.assetId === timed.assetId) group.push(other.clip);
      }
      let shift = p.deltaMs;
      for (const c of group) shift = Math.max(-c.source.startMs, Math.min(Math.max(0, sourceLimit(ctx, c) - c.source.durationMs) - c.source.startMs, shift));
      for (const c of group) {
        if (c.speed.mode === 'curve') for (const q of c.speed.points) q.sourceMs += shift;
        c.source.startMs += shift;
      }
      return { sourceStartMs: timed.source.startMs };
    },
  }),
  defineCommand({
    name: 'delete_clips', title: '删除片段',
    description: '删除片段。磁吸主轨自动补位；其他轨道传 ripple=true 时后面的片段左移补位。联动片段默认一并删除。',
    params: z.object({ clipIds: z.array(Id).min(1), ripple: z.boolean().default(false), includeLinked: z.boolean().default(true) }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => ctx.edit(id, `clipIds[${i}]`));
      const ids = p.includeLinked ? expandSelection(ctx, p.clipIds, { links: true }) : [...new Set(p.clipIds)];
      const removed = ids.filter((id) => !ctx.find(id).track.locked);
      const tracks = new Map(removed.map((id) => { const { track } = ctx.find(id); return [track.id, track] as const; }));
      const gone = new Set(removed);
      for (const track of tracks.values()) {
        const before = plain(track.clips);
        track.clips = track.clips.filter((c) => !gone.has(c.id));
        if (!p.ripple || isMagnetic(ctx.draft, track)) continue;
        // 每个留下的片段左移它前面被删掉的总时长
        let shift = 0;
        const shifts = new Map<string, number>();
        for (const c of before) if (gone.has(c.id)) shift += c.durationMs; else if (shift) shifts.set(c.id, shift);
        for (const c of track.clips) { const by = shifts.get(c.id); if (by) moveTo(ctx, c, c.startMs - by); }
      }
      return { deletedClipIds: removed };
    },
  }),
  defineCommand({
    name: 'delete_ranges', title: '删除时间段',
    description: '剪掉时间线上的一段或多段时间并让后面内容左移，适合去静音、去口误、删废镜头。跨过剪口的文字、贴纸、图片、动效、滤镜和特效会缩短而不切断。所有时间以执行前的时间线为准。未与视频联动的音频（如背景音乐）默认保持不动，audio=all 时一起剪。ripple=false 只清空不补位。',
    params: z.object({
      ranges: z.array(z.object({ startMs: Ms, endMs: Ms })).min(1).max(2000),
      ripple: z.boolean().default(true), audio: z.enum(['linked', 'all']).default('linked'),
      trackIds: z.array(Id).optional().describe('只处理这些轨道（点名的音频轨一律会剪），缺省为全部未锁定轨道'), sequenceId: SequenceId,
    }),
    execute(ctx, p) {
      const sequence = ctx.sequence(p.sequenceId);
      p.trackIds?.forEach((id, i) => { if (!sequence.tracks.some((t) => t.id === id)) ctx.fail('NOT_FOUND', `轨道 ${id} 不在该时间线中`, `trackIds[${i}]`); ctx.editTrack(id, `trackIds[${i}]`); });
      const merged: [number, number][] = [];
      for (const r of [...p.ranges].sort((a, b) => a.startMs - b.startMs)) {
        const s = alignToFrame(r.startMs, ctx.fps), e = alignToFrame(r.endMs, ctx.fps);
        if (e <= s) continue;
        const last = merged[merged.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e); else merged.push([s, e]);
      }
      if (!merged.length) ctx.fail('OUT_OF_RANGE', '时间段为空', 'ranges', 'endMs 应大于 startMs');
      const linkedToVideo = new Set(sequence.tracks.filter((t) => t.type === 'video').flatMap((t) => t.clips.map((c) => c.linkId)).filter(Boolean));
      const links = new Map<string, string>();
      for (const track of sequence.tracks) {
        if (track.locked || (p.trackIds && !p.trackIds.includes(track.id))) continue;
        const stays = new Set(track.type === 'audio' && p.audio === 'linked' && !p.trackIds ? track.clips.filter((c) => !c.linkId || !linkedToVideo.has(c.linkId)).map((c) => c.id) : []);
        if (track.clips.length && stays.size === track.clips.length) continue;
        const movable = track.clips.filter((c) => !stays.has(c.id));
        const kept = track.clips.filter((c) => stays.has(c.id));
        // 在普通数组上操作，数百段静音 × 上千片段时避免代理数组的开销
        const work = { ...plain(track), clips: movable };
        const removedBefore = (ms: number) => merged.reduce((sum, [s, e]) => sum + Math.max(0, Math.min(ms, e) - s), 0);
        const whole: Clip[] = [];
        if (p.ripple) work.clips = movable.filter((c) => { const left = shortenAcross(ctx, c, merged); if (left) whole.push(c); return left === null; });
        merged.forEach(([s, e], i) => {
          // 切出的右半段换一个联动号，同一区间内的联动伙伴保持一致
          for (const c of clearRange(ctx, work, s, e)) if (c.linkId) {
            const key = `${c.linkId}@${i}`;
            if (!links.has(key)) links.set(key, ctx.newId('link'));
            c.linkId = links.get(key)!;
          }
        });
        work.clips.push(...whole);
        if (p.ripple && !isMagnetic(ctx.draft, track)) for (const c of work.clips) moveTo(ctx, c, c.startMs - removedBefore(c.startMs));
        track.clips = [...work.clips, ...kept].sort((a, b) => a.startMs - b.startMs);
      }
      if (p.ripple) ctx.linkageHandled = true;
      return { removedMs: merged.reduce((sum, [s, e]) => sum + e - s, 0) };
    },
  }),
  defineCommand({
    name: 'close_gaps', title: '消除间隙',
    description: '让指定轨道的片段首尾相接，消除空隙。',
    params: z.object({ trackId: Id, fromMs: Ms.default(0) }),
    execute(ctx, p) {
      const { track } = ctx.editTrack(p.trackId);
      let cursor = p.fromMs;
      for (const clip of track.clips) { if (clip.startMs < p.fromMs) { cursor = Math.max(cursor, clipEnd(clip)); continue; } moveTo(ctx, clip, cursor); cursor = clipEnd(clip); }
    },
  }),
  defineCommand({
    name: 'duplicate_clips', title: '复制片段',
    description: '复制片段并放到 atMs；缺省紧接在所选片段之后。主轨片段的副本仍插入主轨，toMain=false 则放到画中画轨。返回新片段 ID（与 clipIds 顺序无关，按轨道和时间排列）。',
    params: z.object({ clipIds: z.array(Id).min(1), atMs: Ms.optional(), toMain: z.boolean().default(true) }),
    execute(ctx, p) {
      const found = p.clipIds.map((id, i) => ctx.find(id, `clipIds[${i}]`));
      const board = copyClips(plain(ctx.draft), p.clipIds)!;
      const at = p.atMs ?? Math.max(...found.map((f) => clipEnd(f.clip)));
      return { clipIds: paste(ctx, board, at, found[0]!.sequenceId, p.toMain) };
    },
  }),
  defineCommand({
    name: 'paste_clips', title: '粘贴', ai: false,
    description: '粘贴剪贴板内容（由 copyClips 生成，可来自其他草稿）。',
    params: z.object({ clipboard: ClipboardSchema, atMs: Ms, toMain: z.boolean().default(true), sequenceId: SequenceId }),
    execute: (ctx, p) => ({ clipIds: paste(ctx, p.clipboard, p.atMs, p.sequenceId, p.toMain) }),
  }),
  defineCommand({
    name: 'replace_clip_asset', title: '替换素材',
    description: '把片段换成另一个素材，保留位置、时长、特效、动画和关键帧。新素材不够长时片段会缩短。视频与图片可互换；音频只能换音频，内置音乐、音效可直接写资源 ID。换成图片时去掉防抖，声音片段的踩点会清空。',
    params: z.object({ clipId: Id, assetId: Id, sourceStartMs: Ms.default(0) }),
    execute(ctx, p) {
      const { clip, track } = ctx.edit(p.clipId);
      const asset = ctx.playable(p.assetId);
      const visual = clip.type === 'video' || clip.type === 'image';
      if (!(visual && (asset.type === 'video' || asset.type === 'image')) && !(clip.type === 'audio' && asset.type === 'audio')) ctx.fail('TYPE_MISMATCH', `不能用 ${asset.type} 素材替换${clip.id}`, 'assetId', visual ? '选择视频或图片素材' : '选择音频素材');
      const index = track.clips.findIndex((c) => c.id === clip.id);
      const old = plain(clip) as Clip & Record<string, unknown>;
      const next: Record<string, unknown> = { ...old, type: asset.type, assetId: asset.id };
      if (asset.type === 'image') {
        for (const key of ['source', 'speed', 'reversed', 'audio', 'freezeMs', 'audioDetached', 'stabilize']) delete next[key];
        next.keyframes = Object.fromEntries(Object.entries(old.keyframes).filter(([k]) => !k.startsWith('audio.')));
      } else {
        const rate = isTimedClip(old) && old.speed.mode === 'constant' ? old.speed.rate : 1;
        const from = Math.min(p.sourceStartMs, Math.max(0, asset.durationMs - 1));
        const source = { startMs: from, durationMs: Math.max(1, Math.min(asset.durationMs - from, Math.round(old.durationMs * rate))) };
        const speed: Speed = { mode: 'constant', rate };
        Object.assign(next, { source, speed, durationMs: Math.min(old.durationMs, alignedDuration(old.startMs, sourceToTimelineDuration(source, speed), ctx.fps)) });
        if (asset.type === 'video') next.freezeMs = null; else if (old.assetId !== asset.id) next.beatsMs = [];
      }
      track.clips[index] = ClipSchema.parse(next);
      return { durationMs: next.durationMs as number };
    },
  }),
  defineCommand({
    name: 'replace_graphic', title: '更新动效', ai: false,
    description: '把一个动效片段换成它重新渲染后的版本（assetId 为新画面的素材，须带 graphic）。位置、大小、动画、关键帧、变速都保留；画面变长或变短时，没剪过结尾的片段随之伸缩，剪过的保持选区。变长后放不下时换到上方的空轨，不推动别的片段。whole 为 true 时显示全部画面。旧画面不再被使用时一并移除。只影响这一个片段。',
    params: z.object({ clipId: Id, assetId: Id, whole: z.boolean().default(false) }),
    execute(ctx, p) {
      const location = ctx.edit(p.clipId), { clip, track } = location, asset = ctx.asset(p.assetId), old = 'assetId' in clip ? ctx.draft.assets[clip.assetId] : undefined;
      if (clip.type !== 'video' || !old?.graphic) return ctx.fail('TYPE_MISMATCH', `${clip.id} 不是动效片段`, 'clipId', '换成别的素材用 replace_clip_asset');
      if (asset.type !== 'video' || !asset.graphic) ctx.fail('TYPE_MISMATCH', `素材 ${asset.id} 不是渲染好的动效`, 'assetId');
      const { startMs, durationMs } = clip.source, end = startMs + durationMs, limit = asset.durationMs, open = end >= old.durationMs - frameMs(ctx);
      clip.assetId = asset.id;
      if (clip.freezeMs !== null) clip.freezeMs = Math.min(clip.freezeMs, Math.max(0, limit - 1));
      else {
        const from = p.whole ? 0 : Math.min(startMs, limit - 1), to = p.whole || (open && limit !== old.durationMs) ? limit : Math.max(from + 1, Math.min(end, limit));
        if (from !== startMs || to !== end) {
          clip.source = { startMs: from, durationMs: to - from };
          clip.durationMs = timelineDuration(ctx, plain(clip) as TimedClip);
          const next = track.clips[track.clips.findIndex((c) => c.id === clip.id) + 1];
          if (next && next.startMs < clipEnd(clip) && !isMagnetic(ctx.draft, track)) {
            // 上方轨道的内容多半对着口播，不能为它挪动
            if (track.main) pushRight(ctx, track, clip.id);
            else { const sequence = ctx.sequence(location.sequenceId), trackId = track.id, taken = clone(detach(location)); placeClip(ctx, sequence, taken, taken.startMs, { trackId }); }
          }
        }
      }
      const kept = allSequences(ctx.draft).some(([, s]) => s.tracks.some((t) => t.clips.some((c) => usesAsset(c, old.id)))) || Object.values(ctx.draft.motions).some((m) => m.assetId === old.id);
      if (!kept) delete ctx.draft.assets[old.id];
      const now = ctx.find(p.clipId);
      return { durationMs: now.clip.durationMs, trackId: now.track.id };
    },
  }),
  defineCommand({
    name: 'set_speed', title: '变速',
    description: '改变播放速度，四选一：rate 恒定倍速（0.1-100）；durationMs 按目标时长反推倍速；presetId 曲线变速预设（kind=speedCurve）；points 自定义曲线（x 为片段内 0..1 位置）。时长随之变化，关键帧跟随内容。preservePitch 控制是否保持音调。',
    params: z.object({
      clipIds: z.array(Id).min(1), rate: z.number().min(MIN_RATE).max(MAX_RATE).optional(), durationMs: Ms.min(1).optional(), presetId: Id.optional(),
      points: z.array(z.object({ x: z.number().min(0).max(1), rate: z.number().min(MIN_RATE).max(10) })).min(2).max(32).optional(),
      preservePitch: z.boolean().optional(), includeLinked: z.boolean().default(true),
    }),
    execute(ctx, p) {
      const given = [p.rate, p.durationMs, p.presetId, p.points].filter((v) => v !== undefined).length;
      if (given > 1 || (given === 0 && p.preservePitch === undefined)) ctx.fail('INVALID_PARAMS', 'rate、durationMs、presetId、points 需且只能给一个', 'rate');
      const ids = p.includeLinked ? expandSelection(ctx, p.clipIds, { links: true }) : p.clipIds;
      return {
        clips: ids.map((id, i) => {
          const { clip, track } = ctx.edit(id, `clipIds[${i}]`);
          const timed = ctx.expect(clip, isTimedClip, '变速', `clipIds[${i}]`);
          if (timed.type === 'video' && timed.freezeMs !== null) ctx.fail('TYPE_MISMATCH', '定格片段不能变速，直接裁剪时长即可', `clipIds[${i}]`);
          if (p.preservePitch !== undefined) timed.audio.preservePitch = p.preservePitch;
          if (given) {
            const before = plain(timed) as TimedClip;
            const speed = speedFrom(ctx, before, p);
            const after = { ...before, speed };
            remapKeyframes(timed, (t) => sourceToClipTime(after, clipToSourceTime(before, t)));
            timed.speed = speed;
            timed.durationMs = timelineDuration(ctx, plain(timed) as TimedClip);
            if (!isMagnetic(ctx.draft, track)) pushRight(ctx, track, timed.id);
          }
          return { clipId: id, durationMs: timed.durationMs };
        }),
      };
    },
  }),
  defineCommand({
    name: 'set_reversed', title: '倒放',
    description: '开启或关闭倒放。画面和声音一起反向播放，时长不变。',
    params: z.object({ clipIds: z.array(Id).min(1), reversed: z.boolean(), includeLinked: z.boolean().default(true) }), timing: false,
    execute(ctx, p) {
      const ids = p.includeLinked ? expandSelection(ctx, p.clipIds, { links: true }) : p.clipIds;
      ids.forEach((id, i) => { ctx.expect(ctx.edit(id, `clipIds[${i}]`).clip, isTimedClip, '倒放', `clipIds[${i}]`).reversed = p.reversed; });
    },
  }),
  defineCommand({
    name: 'freeze_frame', title: '定格',
    description: '在视频片段的 atMs 处插入一段静止画面，原片段从此处分成两段，后半段连同它的联动声音和其上的字幕、贴纸一起顺延。',
    params: z.object({ clipId: Id, atMs: Ms, durationMs: Ms.min(1).default(DEFAULT_DURATION_MS.freeze) }),
    execute(ctx, p) {
      const location = ctx.edit(p.clipId);
      const { clip, track, sequenceId } = location;
      if (clip.type !== 'video') return ctx.fail('TYPE_MISMATCH', '只有视频片段可以定格', 'clipId');
      const at = alignToFrame(p.atMs, ctx.fps);
      if (!contains(clip, at)) ctx.fail('OUT_OF_RANGE', `${p.atMs}ms 不在片段内（${clip.startMs}-${clipEnd(clip)}ms）`, 'atMs');
      const local = at - clip.startMs;
      const frozenAt = clip.freezeMs ?? Math.round(Math.min(clip.source.startMs + clip.source.durationMs - 1, Math.max(clip.source.startMs, clipToSourceTime(plain(clip), local))));
      const right = splitAt(ctx, location, at);
      // 分离出去仍联动的声音同处切开，后半段跟着画面顺延
      if (right?.linkId) {
        const old = right.linkId, linkId = ctx.newId('link');
        right.linkId = linkId;
        for (const t of ctx.sequence(sequenceId).tracks) if (t.id !== track.id && !t.locked) for (const c of [...t.clips]) if (c.linkId === old && contains(c, at)) {
          const rest = splitAt(ctx, { sequenceId, track: t, trackIndex: 0, clip: c, index: 0 }, at);
          if (!rest) continue;
          rest.linkId = linkId;
          moveTo(ctx, rest, rest.startMs + p.durationMs);
          pushRight(ctx, t, rest.id);
        }
      }
      const still = cloneClip(ctx, plain(track.clips.find((c) => c.id === clip.id)!) as typeof clip);
      Object.assign(still, { freezeMs: frozenAt, keyframes: {}, linkId: null, transition: null, animations: { in: null, out: null, loop: null }, durationMs: p.durationMs, audioDetached: false });
      const index = track.clips.findIndex((c) => c.id === clip.id) + (local > 0 ? 1 : 0);
      const magnetic = isMagnetic(ctx.draft, track);
      placeClip(ctx, ctx.sequence(sequenceId), still, at, magnetic ? { trackId: track.main ? 'main' : track.id, index } : { trackId: track.id, conflict: 'push' });
      if (!magnetic) { track.clips.sort((a, b) => a.startMs - b.startMs || (a.id === still.id ? -1 : 1)); pushRight(ctx, track, still.id); }
      return { freezeClipId: still.id, rightClipId: right?.id ?? clip.id };
    },
  }),

  // ---------- 音频与联动 ----------
  defineCommand({
    name: 'detach_audio', title: '分离音频',
    description: '把视频片段的声音分离成独立音频片段，放到音频轨同一位置，视频片段不再出声。link=true 时两者保持联动。',
    params: z.object({ clipIds: z.array(Id).min(1), link: z.boolean().default(false) }),
    execute(ctx, p) {
      return {
        audioClipIds: p.clipIds.map((id, i) => {
          const { clip, sequenceId } = ctx.edit(id, `clipIds[${i}]`);
          if (clip.type !== 'video' || !ctx.asset(clip.assetId).hasAudio || clip.freezeMs !== null) return ctx.fail('TYPE_MISMATCH', `${id} 没有可分离的声音`, `clipIds[${i}]`, '选择带音轨的视频片段');
          if (clip.audioDetached) ctx.fail('NO_CHANGE', `${id} 的音频已分离`, `clipIds[${i}]`);
          const source = plain(clip);
          const linkId = p.link ? source.linkId ?? ctx.newId('link') : null;
          const audio: AudioClip = {
            id: ctx.newId('clip'), type: 'audio', name: source.name, startMs: source.startMs, durationMs: source.durationMs, disabled: source.disabled, linkId, groupId: null,
            keyframes: Object.fromEntries(Object.entries(source.keyframes).filter(([k]) => k.startsWith('audio.'))),
            assetId: source.assetId, source: { ...source.source }, speed: source.speed, reversed: source.reversed, audio: source.audio, beatsMs: [], detachedFrom: id,
          };
          clip.audioDetached = true;
          if (p.link) clip.linkId = linkId;
          for (const key of Object.keys(clip.keyframes)) if (key.startsWith('audio.')) delete clip.keyframes[key];
          placeClip(ctx, ctx.sequence(sequenceId), audio, audio.startMs);
          return audio.id;
        }),
      };
    },
  }),
  defineCommand({
    name: 'restore_audio', title: '还原音频',
    description: '撤回音频分离：视频恢复原声，并删除由它分离出的音频片段。',
    params: z.object({ clipIds: z.array(Id).min(1) }),
    execute(ctx, p) {
      p.clipIds.forEach((id, i) => {
        const { clip, sequenceId } = ctx.edit(id, `clipIds[${i}]`);
        if (clip.type !== 'video' || !clip.audioDetached) return ctx.fail('NO_CHANGE', `${id} 的音频未被分离`, `clipIds[${i}]`);
        const overlap = (a: TimedClip) => Math.min(a.source.startMs + a.source.durationMs, clip.source.startMs + clip.source.durationMs) - Math.max(a.source.startMs, clip.source.startMs) > 1;
        const { tracks } = ctx.sequence(sequenceId);
        /** 声音属于哪段画面：记录的片段优先；它已不存在或内容对不上（画面后来被切开）时，归内容重合的这一段 */
        const mine = (c: Clip): c is AudioClip => {
          if (c.type !== 'audio' || !c.detachedFrom || c.assetId !== clip.assetId || !overlap(c)) return false;
          if (c.detachedFrom === id) return true;
          const owner = tracks.flatMap((t) => t.clips).find((o) => o.id === c.detachedFrom);
          return !(owner?.type === 'video' && owner.audioDetached && owner.source.startMs < clip.source.startMs + clip.source.durationMs && owner.source.startMs + owner.source.durationMs > clip.source.startMs);
        };
        clip.audioDetached = false;
        let first = true;
        for (const track of tracks) {
          if (track.type !== 'audio' || track.locked) continue;
          for (const audio of track.clips.filter(mine)) {
            if (first) {
              clip.audio = plain(audio.audio); first = false;
              const shift = audio.startMs - clip.startMs;
              for (const [path, frames] of Object.entries(plain(audio.keyframes))) if (path.startsWith('audio.')) clip.keyframes[path] = frames.map((k) => ({ ...k, timeMs: k.timeMs + shift }));
            }
            // 声音比画面长（只切了画面）时只收回内容相同的这一段，其余留给另外几段
            const work = { ...plain(track), clips: [audio as Clip] }, timing = plain(audio), { startMs, durationMs } = clip.source;
            const edges = [startMs, startMs + durationMs].map((s) => alignToFrame(audio.startMs + sourceToClipTime(timing, s), ctx.fps)).sort((a, b) => a - b);
            const sliver = 2 * frameMs(ctx) + 1, from = edges[0]! - audio.startMs < sliver ? 0 : edges[0]!, to = clipEnd(audio) - edges[1]! < sliver ? clipEnd(audio) : edges[1]!;
            clearRange(ctx, work, from, to);
            track.clips.splice(track.clips.findIndex((c) => c.id === audio.id), 1, ...work.clips);
          }
        }
      });
    },
  }),
  defineCommand({
    name: 'link_clips', title: '联动片段', timing: false,
    description: '让多个片段联动：一起移动、裁剪、分割、删除、变速。',
    params: z.object({ clipIds: z.array(Id).min(2) }),
    execute(ctx, p) {
      const linkId = ctx.newId('link');
      p.clipIds.forEach((id, i) => { ctx.edit(id, `clipIds[${i}]`).clip.linkId = linkId; });
      return { linkId };
    },
  }),
  defineCommand({
    name: 'unlink_clips', title: '取消联动', timing: false,
    description: '解除片段的联动关系。',
    params: z.object({ clipIds: z.array(Id).min(1) }),
    execute(ctx, p) { for (const id of expandSelection(ctx, p.clipIds, { links: true })) ctx.edit(id).clip.linkId = null; },
  }),
  defineCommand({
    name: 'group_clips', title: '编组', timing: false,
    description: '把片段编为一组，在界面上一起选中和移动。',
    params: z.object({ clipIds: z.array(Id).min(2) }),
    execute(ctx, p) {
      const groupId = ctx.newId('group');
      p.clipIds.forEach((id, i) => { ctx.edit(id, `clipIds[${i}]`).clip.groupId = groupId; });
      return { groupId };
    },
  }),
  defineCommand({
    name: 'ungroup_clips', title: '取消编组', timing: false,
    description: '解散片段所在的编组。',
    params: z.object({ clipIds: z.array(Id).min(1) }),
    execute(ctx, p) { for (const id of expandSelection(ctx, p.clipIds, { groups: true })) ctx.edit(id).clip.groupId = null; },
  }),

  // ---------- 复合片段 ----------
  defineCommand({
    name: 'create_compound', title: '新建复合片段',
    description: '把多个片段（可跨轨道）合成一个复合片段，之后可作为整体变速、加特效、加动画；内部仍可编辑（sequenceId 传返回的 compoundId）。只选磁吸主轨上的片段时，中间隔着的空当会去掉。',
    params: z.object({ clipIds: z.array(Id).min(1), name: z.string().max(200).default('复合片段') }),
    execute(ctx, p) {
      const found = p.clipIds.map((id, i) => ctx.edit(id, `clipIds[${i}]`));
      const { sequenceId } = found[0]!;
      if (found.some((f) => f.sequenceId !== sequenceId)) ctx.fail('INVALID_PARAMS', '所选片段必须在同一时间线', 'clipIds');
      const sequence = ctx.sequence(sequenceId);
      const main = mainTrack(sequence);
      const chosen = new Set(p.clipIds);
      const startMs = found.reduce((n, f) => Math.min(n, f.clip.startMs), Infinity);
      // 磁吸主轨上隔着别的片段选中的几段，合成后同样首尾相接，不把空当带进去
      const packed = isMagnetic(ctx.draft, main) && found.every((f) => f.track.main);
      const mainAt = main.clips.findIndex((c) => chosen.has(c.id));
      const compoundId = ctx.newId('compound');
      const tracks: Track[] = [];
      for (const track of sequence.tracks) {
        const clips = track.clips.filter((c) => chosen.has(c.id)).map(clone);
        if (!clips.length && !track.main) continue;
        tracks.push({ id: ctx.newId('track'), type: track.type, main: track.main, name: track.name, muted: track.muted, hidden: track.hidden, locked: false,
          clips: clips.map((c) => ({ ...c, startMs: c.startMs - startMs })) as Clip[] });
        track.clips = track.clips.filter((c) => !chosen.has(c.id));
      }
      let cursor = 0;
      for (const t of tracks) for (const c of t.clips) { moveTo(ctx, c, packed ? cursor : c.startMs); cursor = clipEnd(c); }
      const endMs = startMs + Math.max(...tracks.map((t) => (t.clips.length ? clipEnd(t.clips[t.clips.length - 1]!) : 0)));
      ctx.draft.compounds[compoundId] = { id: compoundId, name: p.name, tracks, markers: [] };
      const topIndex = Math.max(...found.map((f) => f.trackIndex));
      const clip = makeClip({ id: ctx.newId('clip'), type: 'compound', compoundId, name: p.name, startMs, durationMs: endMs - startMs, source: { startMs: 0, durationMs: endMs - startMs } });
      if (mainAt >= 0) placeClip(ctx, sequence, clip, startMs, { trackId: 'main', conflict: 'push', ...(isMagnetic(ctx.draft, main) ? { index: mainAt } : {}) });
      else {
        const host = sequence.tracks.find((t) => t.type === 'video' && !t.main && !t.locked && isFree(t, startMs, endMs));
        placeClip(ctx, sequence, clip, startMs, host ? { trackId: host.id } : { trackId: 'new', newTrackIndex: topIndex });
      }
      return { clipId: clip.id, compoundId };
    },
  }),
  defineCommand({
    name: 'dissolve_compound', title: '解除复合片段',
    description: '把复合片段还原为内部各片段。变速或倒放过的复合片段需先恢复 1 倍速正放。复合片段自身的特效、动画、变换会丢弃。',
    params: z.object({ clipId: Id }),
    execute(ctx, p) {
      const { clip, track, sequenceId, index } = ctx.edit(p.clipId);
      if (clip.type !== 'compound') return ctx.fail('TYPE_MISMATCH', `${p.clipId} 不是复合片段`, 'clipId');
      if (clip.reversed || clip.speed.mode !== 'constant' || clip.speed.rate !== 1) ctx.fail('TYPE_MISMATCH', '变速或倒放的复合片段不能直接解除', 'clipId', '先用 set_speed rate=1 并关闭倒放');
      const outer = plain(clip);
      const inner = plain(ctx.compound(outer.compoundId));
      const from = outer.source.startMs, to = from + outer.source.durationMs;
      const sequence = ctx.sequence(sequenceId);
      track.clips.splice(index, 1);
      const copies = cloneSet(ctx, inner.tracks.flatMap((t) => t.clips));
      const restored: string[] = [];
      let at = 0, insert = index;
      for (const innerTrack of inner.tracks) {
        // 静音或隐藏的内部轨道单独还原成一条同样设置的轨道，声音画面与合成时一致
        const flagged = innerTrack.muted || innerTrack.hidden;
        let host = flagged && innerTrack.clips.length ? createTrack(ctx, sequence, innerTrack.type).id : undefined;
        for (let i = 0; i < innerTrack.clips.length; i++) {
          const copy = copies[at++]!;
          const a = Math.max(0, from - copy.startMs), b = Math.min(copy.durationMs, to - copy.startMs);
          if (b - a < 1) continue;
          if (a > 0 || b < copy.durationMs) setWindow(ctx, copy, a, b);
          const start = outer.startMs + copy.startMs - from;
          const toMain = innerTrack.main && !flagged, packed = toMain && track.main && isMagnetic(ctx.draft, track);
          const placed = placeClip(ctx, sequence, copy, start, packed ? { trackId: 'main', index: insert++ } : toMain ? { trackId: track.main ? 'main' : track.id } : host ? { trackId: host } : {});
          if (!toMain) host = placed.id;
          restored.push(copy.id);
        }
        if (flagged && host) { const placed = sequence.tracks.find((t) => t.id === host)!; placed.muted = innerTrack.muted; placed.hidden = innerTrack.hidden; }
      }
      return { clipIds: restored };
    },
  }),
  defineCommand({
    name: 'rename_compound', title: '重命名复合片段', timing: false,
    description: '修改复合片段内容的名称。',
    params: z.object({ compoundId: Id, name: z.string().min(1).max(200) }),
    execute(ctx, p) {
      ctx.compound(p.compoundId).name = p.name;
      for (const [, s] of allSequences(ctx.draft)) for (const t of s.tracks) for (const c of t.clips) if (c.type === 'compound' && c.compoundId === p.compoundId) c.name = p.name;
    },
  }),
  defineCommand({
    name: 'set_beats', title: '设置踩点', timing: false,
    description: '在音频片段上显示节拍点，时间线吸附会用到。不给 beatsMs 时使用素材自带的节拍（内置配乐都有），every 为每隔几拍取一个；给出 beatsMs（素材绝对毫秒）则用它，空数组为清除。返回时间线上的节拍时刻，可直接用于卡点剪辑。',
    params: z.object({ clipId: Id, beatsMs: z.array(Ms).max(20000).optional(), every: z.number().int().min(1).max(32).default(1).describe('如 4 表示只取每小节第一拍') }),
    execute(ctx, p) {
      const { clip } = ctx.edit(p.clipId);
      if (clip.type !== 'audio') return ctx.fail('TYPE_MISMATCH', '只有音频片段可以踩点', 'clipId');
      const beats = p.beatsMs ?? ctx.asset(clip.assetId).analysis?.beatsMs ?? ctx.fail('NOT_FOUND', `素材 ${clip.assetId} 还没有节拍数据`, 'beatsMs', '先用 mark_beats 检测节拍，或换用内置配乐');
      clip.beatsMs = [...new Set(beats)].sort((a, b) => a - b).filter((_, i) => i % p.every === 0);
      return { atMs: clipBeats(ctx.draft, plain(clip) as AudioClip) };
    },
  }),
];

function SignedStart() { return z.number().int().optional().describe('左边缘的新位置；磁吸主轨首段向左延长时可为负'); }
