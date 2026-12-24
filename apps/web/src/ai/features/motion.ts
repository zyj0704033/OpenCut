import {
  call, cameraMotionOf, clipBox, clipEnd, clipToSourceTime, pictureSize, resolveClip, rotatePoint, sourceToPicture, stabilizeAt, stabilizeCoverage,
  type Clip, type Draft, type RawCall, type VideoClip,
} from '@opencut/core';
import type { TargetBox } from '@/contracts';
import { services } from '@/app/services.ts';
import { callAi } from '../worker/client.ts';
import { mattes } from '../matte.ts';
import { assetOf, Notice, percent, requireClips, seconds, type FeatureContext, type FeatureResult } from './common.ts';
import { subjectOf } from './picture.ts';

const isMoving = (c: Clip): c is VideoClip => c.type === 'video' && c.freezeMs === null;
const sourceRange = (c: VideoClip) => ({ startMs: c.source.startMs, endMs: c.source.startMs + c.source.durationMs });

/** 视频防抖：分析镜头运动并开启。已有分析时只改强度 */
export async function stabilizeVideo(ctx: FeatureContext, p: { clipIds?: string[] | undefined; strength: number }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, isMoving, '视频'), calls: RawCall[] = [], done: string[] = [], failed: string[] = [], analyzed = new Map<string, boolean>();
  for (const [i, clip] of clips.entries()) {
    const asset = assetOf(ctx.draft, clip), range = sourceRange(clip), key = `${asset.id}|${range.startMs}|${range.endMs}`;
    if (!(cameraMotionOf(ctx.draft, clip) && stabilizeCoverage(ctx.draft, clip) >= 0.98) && !analyzed.has(key)) {
      const data = await services().media.camera.analyze(asset, range, { signal: ctx.job.signal, onProgress: (r) => ctx.job.update(`分析镜头 ${i + 1}/${clips.length}`, (i + r) / clips.length) });
      ctx.job.signal.throwIfAborted();
      analyzed.set(key, data !== null);
      if (data) calls.push(call('save_motion', { kind: 'camera', assetId: asset.id, name: '', ...data }));
    }
    (analyzed.get(key) === false ? failed : done).push(clip.id);
  }
  if (!done.length) throw new Notice('画面过暗、纯色或无法解码，分析不出镜头运动');
  calls.push(call('set_stabilization', { clipIds: done, strength: p.strength }));
  return { calls, summary: `已为 ${done.length} 个片段防抖，强度 ${percent(p.strength)}${failed.length ? `；${failed.length} 个片段画面无法分析，未处理` : ''}`, label: '视频防抖', data: { stabilized: done, ...(failed.length ? { failed } : {}) } };
}

/** 画布上的点 → 素材画面 0..1。sourceToPicture 对坐标是仿射的，取三点求逆即可 */
export function canvasToSource(draft: Draft, sequenceId: string, clip: VideoClip, atMs: number): { map(x: number, y: number): { x: number; y: number }; scaleX: number; scaleY: number; sourceMs: number } {
  const shown = resolveClip(draft, sequenceId, clip, atMs), size = pictureSize(draft, clip), { canvas } = draft, box = clipBox(shown, canvas, size);
  const sourceMs = Math.min(clip.source.startMs + clip.source.durationMs - 1, Math.max(clip.source.startMs, clip.freezeMs ?? clipToSourceTime(clip, atMs - clip.startMs))), shift = stabilizeAt(draft, clip, sourceMs);
  const o = sourceToPicture({ x: 0, y: 0 }, shown, size, shift), a = sourceToPicture({ x: 1, y: 0 }, shown, size, shift), b = sourceToPicture({ x: 0, y: 1 }, shown, size, shift);
  const [ax, ay, bx, by] = [a.x - o.x, a.y - o.y, b.x - o.x, b.y - o.y], det = ax * by - ay * bx || 1e-9;
  return {
    sourceMs, scaleX: canvas.width / Math.max(1, Math.hypot(ax * box.width, ay * box.height)), scaleY: canvas.height / Math.max(1, Math.hypot(bx * box.width, by * box.height)),
    map(x, y) {
      const q = rotatePoint({ x: (x + 0.5) * canvas.width - box.cx, y: (y + 0.5) * canvas.height - box.cy }, -box.rotation), px = q.x / box.width - o.x, py = q.y / box.height - o.y;
      return { x: (px * by - py * bx) / det, y: (py * ax - px * ay) / det };
    },
  };
}

export type TrackTarget = 'person' | 'subject' | 'face';
/** 在某一帧里找出要跟踪的对象，返回素材画面中的框 */
async function findTarget(ctx: FeatureContext, clip: VideoClip, sourceMs: number, target: TrackTarget): Promise<TargetBox> {
  const asset = assetOf(ctx.draft, clip), frames = services().media.createFrameSource();
  ctx.job.update('寻找目标');
  try {
    const frame = await frames.getFrame({ asset, sourceMs, stream: 'ai-track' });
    if (!frame) throw new Notice('这一刻的画面无法读取');
    if (target === 'face') {
      const [face] = await services().faces.getFaces({ clipId: clip.id, assetId: asset.id, sourceMs, frame });
      if (!face) throw new Notice('这一刻的画面里没有找到人脸，请换一个能看清正脸的时刻');
      let [l, t, r, b] = [1, 1, 0, 0];
      for (let i = 0; i < 36; i++) { const x = face.points[i * 2]!, y = face.points[i * 2 + 1]!; l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); }
      return { x: (l + r) / 2, y: (t + b) / 2, width: r - l, height: b - t };
    }
    const image = mattes.shrink(frame), mask = await callAi('matte', { image, target: target === 'person' ? 'person' : 'foreground' }, { signal: ctx.job.signal, transfer: [image], onProgress: ctx.job.worker('寻找目标') });
    const s = subjectOf(mask.mask, mask.width, mask.height, sourceMs);
    if (!s) throw new Notice(`这一刻的画面里没有找到${target === 'person' ? '人物' : '明显的主体'}，请换个时刻或给出 box`);
    return { x: s.x, y: s.y, width: s.width, height: s.height };
  } finally { frames.dispose(); }
}

export interface TrackOptions {
  clipId?: string | undefined; atMs: number; target?: TrackTarget | undefined;
  /** 画布坐标中的框：中心 x/y（边缘 ±0.5），宽高占画布宽、高的比例 */
  box?: { x: number; y: number; width: number; height: number } | undefined;
  name: string; follow?: { clipIds: string[]; place: 'keep' | 'center'; offset?: { x: number; y: number } | undefined } | undefined;
  hide?: 'none' | 'mosaic' | 'blur' | undefined;
}
/** 跟踪画面中的一个目标；可同时让文字贴纸跟着它，或把它打码 */
export async function trackObject(ctx: FeatureContext, p: TrackOptions): Promise<FeatureResult> {
  const at = (c: Clip) => c.startMs <= p.atMs && clipEnd(c) > p.atMs;
  const clip = p.clipId ? requireClips(ctx, [p.clipId], isMoving, '视频')[0]! : requireClips(ctx, undefined, (c): c is VideoClip => isMoving(c) && !c.disabled && at(c), `在 ${p.atMs}ms 处的视频`)[0]!;
  if (!at(clip)) throw new Notice(`${clip.id} 在 ${p.atMs}ms 处没有画面，它位于 ${clip.startMs}-${clipEnd(clip)}ms`);
  const asset = assetOf(ctx.draft, clip), view = canvasToSource(ctx.draft, ctx.sequenceId, clip, p.atMs);
  const box: TargetBox = p.box ? { ...view.map(p.box.x, p.box.y), width: p.box.width * view.scaleX, height: p.box.height * view.scaleY } : await findTarget(ctx, clip, view.sourceMs, p.target ?? 'person');
  if (box.x < 0 || box.x > 1 || box.y < 0 || box.y > 1) throw new Notice(`框的中心不在 ${clip.id} 的画面内，请用 view_frames 看清位置后再给`);
  const range = sourceRange(clip);
  const r = await services().tracker.track({ asset, atMs: view.sourceMs, box, ...range }, { signal: ctx.job.signal, onProgress: (v) => ctx.job.update(`跟踪「${p.name}」`, v) });
  ctx.job.signal.throwIfAborted();
  if (!r) throw new Notice('跟不上这个目标：可能太小、太模糊或对比不足。请换一个更清楚的时刻，或把框画得更贴合');
  const { lost, ...data } = r, calls: RawCall[] = [call('save_motion', { kind: 'object', assetId: asset.id, name: p.name, ...data })], notes: string[] = [];
  if (p.follow) {
    calls.push({ name: 'set_follow', params: { clipIds: p.follow.clipIds, motionId: '$0.motionId', atMs: p.atMs, place: p.follow.place, ...(p.follow.offset ? { offset: p.follow.offset } : {}) } });
    notes.push(`${p.follow.clipIds.length} 个片段会跟着它移动`);
  }
  if (p.hide && p.hide !== 'none') {
    // 复制一层只有马赛克的画面，用跟随目标的蒙版露出来，盖在原片上
    const copy = calls.push(call('duplicate_clips', { clipIds: [clip.id], atMs: clip.startMs, toMain: false })) - 1, id = `$${copy}.clipIds.0`;
    calls.push({ name: 'set_properties', params: { clipIds: [id], properties: { 'audio.muted': true, name: `${p.name} 打码` } } }, { name: 'add_effect', params: { clipIds: [id], resourceId: p.hide === 'blur' ? 'effect_blur' : 'effect_mosaic', params: { intensity: 0.6 } } });
    const mask = calls.push({ name: 'set_mask', params: { clipIds: [id], mask: { resourceId: 'mask_circle', feather: 0.05 } } }) - 1;
    calls.push({ name: 'set_follow', params: { clipIds: [id], maskId: `$${mask}.maskIds.0`, motionId: '$0.motionId', atMs: p.atMs, place: 'cover' } });
    notes.push('已打码');
  }
  const covered = seconds(data.stepMs * data.count);
  return { calls, label: p.hide && p.hide !== 'none' ? `给「${p.name}」打码` : `跟踪「${p.name}」`, summary: `已跟踪「${p.name}」${covered}${notes.length ? `，${notes.join('，')}` : ''}${lost ? `；${lost.message}` : ''}`, data: lost ? { lost } : undefined };
}
