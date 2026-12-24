import { z } from 'zod';
import { followHost, maskTarget, resolveClip, targetOnCanvas } from '../follow.ts';
import { cameraMotionOf, decodeMotion, motionEnd, motionOverlap, stabilizeCoverage, stabilizeZoom } from '../motion.ts';
import { Id, MotionSchema, Ms, isPictureClip, isVisualClip, type Draft, type Follow, type Motion, type PictureClip, type VisualClip } from '../schema/index.ts';
import { clipEnd } from '../time.ts';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { maskOf } from './looks.ts';
import { allSequences } from './normalize.ts';
import { plain } from './ops.ts';

const round = (n: number, digits = 4) => Math.round(n * 10 ** digits) / 10 ** digits;
const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));
function motionOf(ctx: CommandContext, id: string, path: string): Motion {
  return ctx.draft.motions[id] ?? ctx.fail('NOT_FOUND', `没有跟踪目标 ${id}`, path, `现有目标：${Object.values(ctx.draft.motions).filter((m) => m.kind === 'object').map((m) => `${m.id}(${m.name})`).join(', ') || '无，需先在画面上跟踪一个目标'}`);
}
/** 清除对运动数据的引用 */
export function dropFollows(draft: Draft, motionIds: ReadonlySet<string>): void {
  for (const [, s] of allSequences(draft)) for (const t of s.tracks) for (const c of t.clips) {
    if (isVisualClip(c) && c.follow && motionIds.has(c.follow.motionId)) c.follow = null;
    if (isPictureClip(c)) for (const m of c.masks) if (m.follow && motionIds.has(m.follow.motionId)) m.follow = null;
  }
}
/** 沿着「跟随谁」一路查下去，不能绕回自己 */
function assertNoLoop(ctx: CommandContext, draft: Draft, sequenceId: string, clip: VisualClip, follow: Follow, atMs: number): void {
  const seen = new Set([clip.id]);
  let next: Follow | null = follow, from = clip.id;
  while (next) {
    const host = followHost(draft, sequenceId, next, atMs, from);
    if (!host) return;
    if (seen.has(host.id)) ctx.fail('TYPE_MISMATCH', `${clip.id} 与 ${host.id} 会互相跟随`, 'motionId', '先取消其中一个的跟随');
    seen.add(host.id); from = host.id;
    next = host.follow;
  }
}

export const motionCommands = [
  defineCommand({
    name: 'save_motion', title: '保存运动数据', timing: false, ai: false,
    description: '写入画面分析得到的运动数据（encodeCamera / encodeObject 的结果）。kind=camera 会替换该素材同一范围内的旧镜头数据；kind=object 新增一个跟踪目标，给 motionId 则覆盖原有目标（重新跟踪），跟随它的片段保持跟随。',
    params: MotionSchema.omit({ id: true }).extend({ motionId: Id.optional() }),
    execute(ctx, { motionId, ...data }) {
      const asset = ctx.asset(data.assetId);
      if (asset.type !== 'video') ctx.fail('TYPE_MISMATCH', '只有视频素材有运动数据', 'assetId');
      if (!decodeMotion(data)) ctx.fail('INVALID_PARAMS', '运动数据已损坏', 'data', '用 encodeCamera 或 encodeObject 生成');
      if (motionId !== undefined && motionOf(ctx, motionId, 'motionId').kind !== data.kind) ctx.fail('TYPE_MISMATCH', `${motionId} 不是同类数据`, 'motionId');
      if (data.kind === 'camera') for (const old of Object.values(ctx.draft.motions)) {
        if (old.kind === 'camera' && old.assetId === data.assetId && old.startMs >= data.startMs - data.stepMs && motionEnd(old) <= motionEnd(data) + data.stepMs) delete ctx.draft.motions[old.id];
      }
      const id = motionId ?? ctx.newId('motion');
      ctx.draft.motions[id] = { ...data, id, cutsMs: [...data.cutsMs].sort((a, b) => a - b) };
      return { motionId: id };
    },
  }),
  defineCommand({
    name: 'set_stabilization', title: '视频防抖', timing: false,
    description: '开启、调整或关闭视频防抖。strength 0..1：越大越稳，画面裁切也越多，一般 0.5；传 null 关闭。需要素材已有镜头运动分析（没有时会报错，先用智能工具 stabilize_video 分析并开启）。返回裁切造成的放大倍数 zoom，以及分析数据覆盖片段的比例 coverage。',
    params: z.object({ clipIds: z.array(Id).min(1), strength: z.number().min(0).max(1).nullable() }),
    execute(ctx, p) {
      const draft = plain(ctx.draft);
      return {
        clips: p.clipIds.map((id, i) => {
          const at = `clipIds[${i}]`, { clip } = ctx.edit(id, at);
          if (clip.type !== 'video') return ctx.fail('TYPE_MISMATCH', `${id} 不是视频片段，不支持防抖`, at);
          if (p.strength === null) { clip.stabilize = null; return { clipId: id, zoom: 1, coverage: 0 }; }
          const now = plain(clip);
          if (!cameraMotionOf(draft, now)) ctx.fail('NOT_FOUND', `片段 ${id} 的素材还没有镜头运动分析`, at, '先用 stabilize_video 分析');
          clip.stabilize = { strength: p.strength };
          return { clipId: id, zoom: round(stabilizeZoom(draft, now, p.strength), 3), coverage: round(stabilizeCoverage(draft, now), 3) };
        }),
      };
    },
  }),
  defineCommand({
    name: 'set_follow', title: '运动跟踪', timing: false,
    description: '让文字、贴纸、画中画片段（或给 maskId 时让该片段的某个蒙版）跟随一个已跟踪的目标移动，像贴在目标上。motionId 为跟踪目标 ID（见 get_timeline 的「跟踪目标」或 list_motions；没有时先用智能工具 track_object 跟踪）。place：keep 保持 atMs 时刻的当前位置并从此跟随；center 中心对准目标；cover 仅用于蒙版，按目标位置和大小盖住它。offset 在对准后再偏移（画布比例），如 {x:0,y:-0.12} 放在目标上方。scale 随目标远近缩放，rotation 随目标旋转。motionId 传 null 取消跟随，片段停在 atMs 时刻的位置。',
    params: z.object({
      clipIds: z.array(Id).min(1), maskId: Id.optional().describe('让蒙版跟随，此时 clipIds 只能有一个'), motionId: Id.nullable(),
      atMs: Ms.optional().describe('以时间线哪一刻的位置为准，缺省为片段开头'), place: z.enum(['keep', 'center', 'cover']).default('keep'),
      offset: z.object({ x: z.number().min(-2).max(2).default(0), y: z.number().min(-2).max(2).default(0) }).optional(),
      scale: z.boolean().default(true), rotation: z.boolean().default(false),
    }),
    execute(ctx, p) {
      if (p.maskId !== undefined && p.clipIds.length > 1) ctx.fail('INVALID_PARAMS', '蒙版跟随一次只能设置一个片段', 'clipIds');
      if (p.place === 'cover' && p.maskId === undefined) ctx.fail('INVALID_PARAMS', 'cover 只用于蒙版', 'place', '文字、贴纸、画中画用 center');
      const motion = p.motionId === null ? null : motionOf(ctx, p.motionId, 'motionId'), draft = plain(ctx.draft);
      if (motion && motion.kind !== 'object') ctx.fail('TYPE_MISMATCH', `${motion.id} 是镜头数据，不是跟踪目标`, 'motionId');
      const place = p.offset && p.place === 'keep' ? 'center' : p.place, offset = p.offset ?? { x: 0, y: 0 };
      p.clipIds.forEach((id, i) => {
        const at = `clipIds[${i}]`, { clip: raw, track, sequenceId } = ctx.edit(id, at), clip = ctx.expect(raw, isVisualClip, '跟随', at), now = plain(clip) as VisualClip;
        const mask = p.maskId === undefined ? null : maskOf(ctx, id, p.maskId).mask;
        const timeMs = Math.min(clipEnd(clip) - 1, Math.max(clip.startMs, p.atMs ?? clip.startMs)), shown = resolveClip(draft, sequenceId, now, timeMs);
        const animated = (prefix: string, keys: readonly string[]) => keys.some((k) => clip.keyframes[`${prefix}.${k}`]);
        const settle = (target: object, prefix: string, values: object) => {
          for (const [k, v] of Object.entries(values)) { Object.assign(target, { [k]: v }); delete clip.keyframes[`${prefix}.${k}`]; }
        };
        if (mask) {
          const host = shown as PictureClip, prefix = `masks.${mask.id}`, seen = host.masks.find((m) => m.id === mask.id)!;
          // 没有关键帧时，把此刻看到的位置写回自身，改绑或取消都不会跳动
          if (mask.follow && !animated(prefix, ['x', 'y', 'width', 'height', 'rotation'])) settle(mask, prefix, { x: clamp(seen.x, 5), y: clamp(seen.y, 5), width: Math.min(10, seen.width), height: Math.min(10, seen.height), rotation: seen.rotation });
          mask.follow = null;
          if (!motion) return;
          const follow: Follow = { motionId: motion.id, clipId: hostId(ctx, draft, sequenceId, motion, now, timeMs, true), anchor: { x: 0, y: 0, size: 1, rotation: 0 }, scale: p.scale, rotation: p.rotation };
          const target = maskTarget(draft, sequenceId, host, follow, timeMs) ?? ctx.fail('NOT_FOUND', '此刻找不到该目标', 'atMs');
          follow.anchor = target.now;
          if (place !== 'keep') settle(mask, prefix, { x: clamp(target.now.x + offset.x, 5), y: clamp(target.now.y + offset.y, 5) });
          if (place === 'cover') {
            // 目标边长相对画面的比例，略放大以完整盖住
            const side = target.now.size * Math.sqrt(target.frame.width * target.frame.height) * 1.25, wide = aspectOf(draft, motion);
            settle(mask, prefix, { width: Math.min(10, (side * wide) / target.frame.width), height: Math.min(10, side / wide / target.frame.height), rotation: 0 });
          }
          mask.follow = follow;
          return;
        }
        if (track.main && motion) ctx.fail('TYPE_MISMATCH', `${id} 在主轨上，不能跟随`, at, '只有文字、贴纸和画中画可以跟随目标');
        if (clip.follow && !animated('transform', ['x', 'y', 'scale', 'rotation'])) {
          const { x, y, scale, rotation } = shown.transform;
          settle(clip.transform, 'transform', { x: clamp(x, 10), y: clamp(y, 10), scale: Math.min(50, Math.max(0.01, scale)), rotation });
        }
        clip.follow = null;
        if (!motion) return;
        const follow: Follow = { motionId: motion.id, clipId: hostId(ctx, draft, sequenceId, motion, now, timeMs, false), anchor: { x: 0, y: 0, size: 1, rotation: 0 }, scale: p.scale, rotation: p.rotation };
        assertNoLoop(ctx, draft, sequenceId, now, follow, timeMs);
        follow.anchor = targetOnCanvas(draft, sequenceId, follow, timeMs, id) ?? ctx.fail('NOT_FOUND', '此刻找不到该目标', 'atMs');
        if (place !== 'keep') settle(clip.transform, 'transform', { x: clamp(follow.anchor.x + offset.x, 10), y: clamp(follow.anchor.y + offset.y, 10) });
        clip.follow = follow;
      });
    },
  }),
  defineCommand({
    name: 'rename_motion', title: '重命名跟踪目标', timing: false,
    description: '修改跟踪目标的名称，便于辨认。',
    params: z.object({ motionId: Id, name: z.string().min(1).max(100) }),
    execute(ctx, p) { motionOf(ctx, p.motionId, 'motionId').name = p.name; },
  }),
  defineCommand({
    name: 'remove_motions', title: '删除跟踪目标', timing: false,
    description: '删除跟踪目标；跟随它的片段和蒙版取消跟随，回到各自原本的位置。',
    params: z.object({ motionIds: z.array(Id).min(1) }),
    execute(ctx, p) {
      p.motionIds.forEach((id, i) => { motionOf(ctx, id, `motionIds[${i}]`); });
      dropFollows(ctx.draft, new Set(p.motionIds));
      for (const id of p.motionIds) delete ctx.draft.motions[id];
    },
  }),
];

/** 绑定时显示目标的片段 */
function hostId(ctx: CommandContext, draft: Draft, sequenceId: string, motion: Motion, clip: VisualClip, timeMs: number, own: boolean): string {
  // 蒙版优先跟随自己画面里的目标
  if (own && motionOverlap(clip, motion) > 0) return clip.id;
  const host = followHost(draft, sequenceId, { motionId: motion.id, clipId: '' }, timeMs, own ? undefined : clip.id);
  return host?.id ?? ctx.fail('NOT_FOUND', `这条时间线上没有显示「${motion.name || motion.id}」的视频片段`, 'motionId', `目标来自素材 ${motion.assetId}，需与跟随者在同一时间线`);
}
/** 目标在画面上的宽高比的平方根 */
function aspectOf(draft: Draft, motion: Motion): number {
  const path = decodeMotion(motion), asset = draft.assets[motion.assetId];
  if (!path || !asset?.width || !asset.height) return 1;
  const w = path[2]![0]! * asset.width, h = path[3]![0]! * asset.height;
  return w > 0 && h > 0 ? Math.sqrt(w / h) : 1;
}
