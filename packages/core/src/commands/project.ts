import { z } from 'zod';
import {
  AnalysisSchema, AssetSchema, BackgroundSchema, Color, Id, MAX_NAME, Ms, RATIOS, ROOT, TRACK_TYPES,
  type Asset, type Clip, type Draft,
} from '../schema/index.ts';
import { RATIO_VALUES, canvasSizeForAspect } from '../geometry.ts';
import { alignToFrame, frameToMs, nearestFrame, clipEnd } from '../time.ts';
import { makeClip } from '../factory.ts';
import { defineCommand } from './define.ts';
import { dropFollows } from './motion.ts';
import { allSequences } from './normalize.ts';
import { createTrack } from './ops.ts';
import { TextInput, applyTextInput, textBody } from './text-input.ts';

const SequenceId = Id.default(ROOT).describe('时间线：root 为主时间线，或复合片段内容 ID');

/** 画布跟随素材：取短边 1080 */
export function fitCanvasToAsset(draft: Draft, asset: Asset): void {
  if (draft.canvas.ratio !== 'original' || !asset.width || !asset.height) return;
  Object.assign(draft.canvas, canvasSizeForAspect(asset.width / asset.height));
}

export const projectCommands = [
  defineCommand({
    name: 'rename_project', title: '重命名草稿', timing: false,
    description: '修改草稿名称。',
    params: z.object({ name: z.string().min(1).max(MAX_NAME) }),
    execute: ({ draft }, p) => { draft.name = p.name; },
  }),
  defineCommand({
    name: 'set_canvas', title: '设置画布',
    description: '修改画布比例、尺寸或帧率。只给 ratio 时按短边 1080 推算尺寸；ratio=original 跟随主轨第一段素材；给 width/height 则为自定义。片段位置是归一化的，不受影响。改帧率会把所有片段重新对齐到新帧。',
    params: z.object({
      ratio: z.enum(RATIOS).optional(), width: z.number().int().min(16).max(8192).optional(), height: z.number().int().min(16).max(8192).optional(),
      fps: z.number().min(1).max(120).optional(),
    }),
    execute(ctx, p) {
      const { canvas } = ctx.draft;
      if ((p.width === undefined) !== (p.height === undefined)) ctx.fail('INVALID_PARAMS', 'width 与 height 需同时给出', p.width === undefined ? 'width' : 'height');
      if (p.ratio) {
        canvas.ratio = p.ratio;
        const aspect = RATIO_VALUES[p.ratio];
        if (aspect) Object.assign(canvas, canvasSizeForAspect(aspect));
        else if (p.ratio === 'original') {
          const first = ctx.draft.tracks.find((t) => t.main)!.clips.find((c) => c.type === 'video' || c.type === 'image');
          if (first && 'assetId' in first) fitCanvasToAsset(ctx.draft, ctx.asset(first.assetId));
        } else if (p.width === undefined) ctx.fail('INVALID_PARAMS', '自定义比例需给出 width 和 height', 'width');
      }
      if (p.width !== undefined && p.height !== undefined) {
        if (!p.ratio) canvas.ratio = 'custom';
        canvas.width = Math.round(p.width / 2) * 2; canvas.height = Math.round(p.height / 2) * 2;
      }
      if (p.fps !== undefined && p.fps !== canvas.fps) {
        canvas.fps = p.fps;
        for (const [, sequence] of allSequences(ctx.draft)) for (const track of sequence.tracks) for (const clip of track.clips) {
          const start = nearestFrame(clip.startMs, p.fps), end = Math.max(start + 1, nearestFrame(clipEnd(clip), p.fps));
          clip.startMs = frameToMs(start, p.fps); clip.durationMs = frameToMs(end, p.fps) - clip.startMs;
        }
      }
      return { width: canvas.width, height: canvas.height, fps: canvas.fps };
    },
  }),
  defineCommand({
    name: 'set_background', title: '设置背景', timing: false,
    description: '设置画布背景：纯色、主轨画面模糊填充或图片素材。给 clipIds 时只作用于这些主轨片段（background 传 null 则恢复为画布默认）；不给则设置整个画布的默认背景。',
    params: z.object({ background: BackgroundSchema.nullable(), clipIds: z.array(Id).optional() }),
    execute(ctx, p) {
      if (p.background?.type === 'image' && ctx.asset(p.background.assetId, 'background.assetId').type !== 'image') ctx.fail('TYPE_MISMATCH', '背景素材必须是图片', 'background.assetId');
      if (!p.clipIds) {
        ctx.draft.canvas.background = p.background ?? { type: 'color', color: '#000000' };
        return;
      }
      p.clipIds.forEach((id, i) => {
        const { clip } = ctx.edit(id, `clipIds[${i}]`);
        if (!('background' in clip)) return ctx.fail('TYPE_MISMATCH', `${id} 没有画布背景属性`, `clipIds[${i}]`, '仅视频、图片、复合片段支持');
        clip.background = p.background;
      });
    },
  }),
  defineCommand({
    name: 'set_settings', title: '修改剪辑设置',
    description: '开关主轨磁吸（主轨片段首尾相接）与联动（其他轨道片段跟随所依附的主轨片段移动）。',
    params: z.object({ mainMagnetic: z.boolean().optional(), linkage: z.boolean().optional() }),
    execute: ({ draft }, p) => {
      if (p.mainMagnetic !== undefined) draft.settings.mainMagnetic = p.mainMagnetic;
      if (p.linkage !== undefined) draft.settings.linkage = p.linkage;
    },
  }),
  defineCommand({
    name: 'set_cover', title: '设置封面', timing: false,
    description: '设置封面：取时间线某一刻的画面（timeMs）或图片素材（assetId），可叠加文字。clear 为 true 时移除封面。',
    params: z.object({
      timeMs: Ms.optional(), assetId: Id.optional(), texts: z.array(TextInput).default([]), clear: z.boolean().default(false),
    }),
    execute(ctx, p) {
      if (p.clear) { ctx.draft.cover = null; return; }
      if ((p.timeMs === undefined) === (p.assetId === undefined)) ctx.fail('INVALID_PARAMS', 'timeMs 与 assetId 需且只能给一个', 'timeMs');
      if (p.assetId !== undefined && ctx.asset(p.assetId).type !== 'image') ctx.fail('TYPE_MISMATCH', '封面素材必须是图片', 'assetId');
      ctx.draft.cover = {
        source: p.assetId !== undefined ? { kind: 'asset', assetId: p.assetId } : { kind: 'frame', timeMs: alignToFrame(p.timeMs!, ctx.fps) },
        overlays: p.texts.map((t, i) => {
          const clip = makeClip({ id: ctx.newId('clip'), type: 'text', startMs: 0, durationMs: 1000, text: textBody(ctx, t, `texts[${i}]`) });
          applyTextInput(clip, t);
          return clip;
        }),
      };
    },
  }),

  // ---------- 素材 ----------
  defineCommand({
    name: 'add_asset', title: '导入素材', timing: false,
    description: '登记一个素材（文件须已存入素材库，或是内置资源/URL）。返回 assetId。同一文件重复导入会返回已有素材。',
    params: AssetSchema.omit({ id: true }),
    execute(ctx, p) {
      // 参数不同的两段动效，画面可能碰巧一样，仍各是各的
      const same = Object.values(ctx.draft.assets).find((a) => JSON.stringify(a.source) === JSON.stringify(p.source) && a.type === p.type && (!p.graphic || JSON.stringify(a.graphic) === JSON.stringify(p.graphic)));
      if (same) return { assetId: same.id, existed: true };
      if (p.source.kind === 'resource') return { assetId: ctx.audioResource(p.source.resourceId, 'source.resourceId').id, existed: false };
      const id = ctx.newId('asset');
      ctx.draft.assets[id] = { ...p, id };
      return { assetId: id, existed: false };
    },
  }),
  defineCommand({
    name: 'update_asset', title: '修改素材', timing: false,
    description: '重命名素材、移动文件夹，或重新链接丢失的文件（source）。',
    params: z.object({
      assetId: Id, name: z.string().min(1).optional(), folder: z.string().optional(), source: AssetSchema.shape.source.optional(),
      info: z.object({ mimeType: z.string(), sizeBytes: z.number().int().min(0), width: z.number().int().min(0), height: z.number().int().min(0), fps: z.number().min(0), hasAudio: z.boolean(), codec: z.string(), hasAlpha: z.boolean().optional() }).optional().describe('换成另一个文件时它的参数，由导入程序填写'),
    }),
    execute(ctx, { assetId, info, ...patch }) {
      const asset = ctx.asset(assetId);
      for (const [k, v] of Object.entries({ ...patch, ...info })) if (v !== undefined) Object.assign(asset, { [k]: v });
    },
  }),
  defineCommand({
    name: 'remove_asset', title: '删除素材',
    description: '从草稿移除素材。仍被使用时会报错；force 为 true 时连同使用它的片段一起删除，用到的 LUT、背景和字体则去掉或恢复默认。',
    params: z.object({ assetIds: z.array(Id).min(1), force: z.boolean().default(false) }),
    execute(ctx, p) {
      const removed: string[] = [];
      p.assetIds.forEach((id, i) => {
        ctx.asset(id, `assetIds[${i}]`);
        const users = allSequences(ctx.draft).flatMap(([, s]) => s.tracks.flatMap((t) => t.clips.filter((c) => usesAsset(c, id)).map((clip) => ({ track: t, clip }))));
        const { background } = ctx.draft.canvas, { cover } = ctx.draft;
        const asBackground = background.type === 'image' && background.assetId === id;
        const lettering = cover?.overlays.filter((c) => usesFont(c, id)) ?? [];
        const asCover = (cover?.source.kind === 'asset' && cover.source.assetId === id) || lettering.length > 0;
        if ((users.length || asBackground || asCover) && !p.force) ctx.fail('IN_USE', `素材 ${id} 正被使用：${users.slice(0, 10).map((u) => u.clip.id).join(', ')}${asBackground ? ' 画布背景' : ''}${asCover ? ' 封面' : ''}`, `assetIds[${i}]`, '先删除这些片段，或传 force: true 一并处理');
        for (const { track, clip } of users) {
          if ('assetId' in clip && clip.assetId === id) {
            if (track.locked) ctx.fail('LOCKED', `使用该素材的轨道 ${track.id} 已锁定`, `assetIds[${i}]`);
            track.clips.splice(track.clips.findIndex((c) => c.id === clip.id), 1); removed.push(clip.id);
          } else {
            if ('color' in clip && clip.color?.lut?.assetId === id) clip.color.lut = null;
            if ('background' in clip && clip.background?.type === 'image' && clip.background.assetId === id) clip.background = null;
            resetFont(clip, id);
          }
        }
        if (asBackground) ctx.draft.canvas.background = { type: 'color', color: '#000000' };
        if (cover?.source.kind === 'asset' && cover.source.assetId === id) ctx.draft.cover = null;
        for (const c of lettering) resetFont(c, id);
        delete ctx.draft.assets[id];
        const gone = new Set(Object.values(ctx.draft.motions).filter((m) => m.assetId === id).map((m) => m.id));
        dropFollows(ctx.draft, gone);
        for (const m of gone) delete ctx.draft.motions[m];
      });
      return { removedClipIds: removed };
    },
  }),
  defineCommand({
    name: 'set_asset_analysis', title: '更新素材分析', timing: false,
    description: '写入素材的语义信息（描述、逐字稿、镜头、节拍、静音段、高光等），与已有分析按字段合并。',
    params: z.object({ assetId: Id, analysis: AnalysisSchema }),
    execute(ctx, p) { const a = ctx.asset(p.assetId); a.analysis = { ...a.analysis, ...p.analysis }; },
  }),

  // ---------- 轨道 ----------
  defineCommand({
    name: 'add_track', title: '新建轨道',
    description: '新建空轨道。通常不必显式调用：添加片段时会自动选轨或建轨。index 为从下往上的位置。',
    params: z.object({ type: z.enum(TRACK_TYPES), index: z.number().int().min(0).optional(), name: z.string().default(''), sequenceId: SequenceId }),
    execute(ctx, p) {
      const track = createTrack(ctx, ctx.sequence(p.sequenceId), p.type, p.index);
      track.name = p.name;
      return { trackId: track.id };
    },
  }),
  defineCommand({
    name: 'update_track', title: '修改轨道', timing: false,
    description: '修改轨道名称、静音、锁定、隐藏。锁定的轨道不能编辑，隐藏的轨道不显示画面，静音的轨道不出声。',
    params: z.object({ trackId: Id, name: z.string().optional(), muted: z.boolean().optional(), locked: z.boolean().optional(), hidden: z.boolean().optional() }),
    execute(ctx, { trackId, ...patch }) {
      const track = allSequences(ctx.draft).flatMap(([, s]) => s.tracks).find((t) => t.id === trackId) ?? ctx.editTrack(trackId).track;
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) Object.assign(track, { [k]: v });
    },
  }),
  defineCommand({
    name: 'move_track', title: '调整轨道顺序',
    description: '改变轨道上下层级。index 为目标下标（从下往上）。主轨不能移动，音频轨只能在主轨之下，其他轨道只能在主轨之上。',
    params: z.object({ trackId: Id, index: z.number().int().min(0) }),
    execute(ctx, p) {
      const { sequenceId, track, index } = ctx.editTrack(p.trackId);
      if (track.main) ctx.fail('TYPE_MISMATCH', '主轨位置固定', 'trackId');
      const { tracks } = ctx.sequence(sequenceId);
      const [taken] = tracks.splice(index, 1);
      const main = tracks.findIndex((t) => t.main);
      const at = taken!.type === 'audio' ? Math.min(p.index, main) : Math.min(Math.max(p.index, main + 1), tracks.length);
      tracks.splice(at, 0, taken!);
      return { index: at };
    },
  }),
  defineCommand({
    name: 'remove_track', title: '删除轨道',
    description: '删除轨道及其全部片段。主轨不能删除。',
    params: z.object({ trackId: Id }),
    execute(ctx, p) {
      const { sequenceId, track, index } = ctx.editTrack(p.trackId);
      if (track.main) ctx.fail('TYPE_MISMATCH', '主轨不能删除', 'trackId', '用 delete_clips 清空主轨片段');
      ctx.sequence(sequenceId).tracks.splice(index, 1);
    },
  }),

  // ---------- 标记 ----------
  defineCommand({
    name: 'add_marker', title: '添加标记', timing: false,
    description: '在时间线上加标记，可带名称、备注和持续时长。',
    params: z.object({ timeMs: Ms, durationMs: Ms.default(0), name: z.string().default(''), note: z.string().default(''), color: Color.default('#22d3ee'), sequenceId: SequenceId }),
    execute(ctx, { sequenceId, ...p }) {
      const { markers } = ctx.sequence(sequenceId);
      const marker = { ...p, id: ctx.newId('marker'), timeMs: alignToFrame(p.timeMs, ctx.fps) };
      markers.push(marker);
      markers.sort((a, b) => a.timeMs - b.timeMs);
      return { markerId: marker.id };
    },
  }),
  defineCommand({
    name: 'update_marker', title: '修改标记', timing: false,
    description: '修改标记的时间、名称、备注、颜色或时长。',
    params: z.object({ markerId: Id, timeMs: Ms.optional(), durationMs: Ms.optional(), name: z.string().optional(), note: z.string().optional(), color: Color.optional() }),
    execute(ctx, { markerId, ...patch }) {
      for (const [, { markers }] of allSequences(ctx.draft)) {
        const marker = markers.find((m) => m.id === markerId);
        if (!marker) continue;
        for (const [k, v] of Object.entries(patch)) if (v !== undefined) Object.assign(marker, { [k]: k === 'timeMs' ? alignToFrame(v as number, ctx.fps) : v });
        markers.sort((a, b) => a.timeMs - b.timeMs);
        return;
      }
      ctx.fail('NOT_FOUND', `标记 ${markerId} 不存在`, 'markerId');
    },
  }),
  defineCommand({
    name: 'remove_markers', title: '删除标记', timing: false,
    description: '删除指定标记；不给 markerIds 则清空该时间线的全部标记。',
    params: z.object({ markerIds: z.array(Id).optional(), sequenceId: SequenceId }),
    execute(ctx, p) {
      const sequence = ctx.sequence(p.sequenceId);
      p.markerIds?.forEach((id, i) => { if (!sequence.markers.some((m) => m.id === id)) ctx.fail('NOT_FOUND', `标记 ${id} 不存在`, `markerIds[${i}]`); });
      sequence.markers = p.markerIds ? sequence.markers.filter((m) => !p.markerIds!.includes(m.id)) : [];
    },
  }),
];

/** 片段是否用到某个素材：画面声音本身、LUT、背景图或字体 */
export function usesAsset(clip: Clip, id: string): boolean {
  return ('assetId' in clip && clip.assetId === id) || ('color' in clip && clip.color?.lut?.assetId === id)
    || ('background' in clip && clip.background?.type === 'image' && clip.background.assetId === id) || usesFont(clip, id);
}
const usesFont = (clip: Clip, id: string): boolean => clip.type === 'text' && (clip.text.style.fontId === id || clip.text.runs.some((r) => r.style.fontId === id));
function resetFont(clip: Clip, id: string): void {
  if (clip.type !== 'text') return;
  if (clip.text.style.fontId === id) clip.text.style.fontId = 'font_sans';
  for (const r of clip.text.runs) if (r.style.fontId === id) delete r.style.fontId;
}
