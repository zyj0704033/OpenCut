import { evaluateClip } from './evaluate.ts';
import { clipBox, rotatePoint, sourceToPicture, toBoxSpace, type Size } from './geometry.ts';
import { motionOverlap, objectAt, stabilizeAt } from './motion.ts';
import {
  ROOT, isPictureClip, isVisualClip,
  type Anchor, type Clip, type Draft, type Follow, type Mask, type Motion, type PictureClip, type Track, type Transform, type VideoClip, type VisualClip,
} from './schema/index.ts';
import { clipEnd, clipToSourceTime, localTime } from './time.ts';

const tracksOf = (draft: Draft, sequenceId: string): readonly Track[] => (sequenceId === ROOT ? draft.tracks : draft.compounds[sequenceId]?.tracks ?? []);
const MAX_DEPTH = 6;

/**
 * 目标此刻由哪个片段显示。优先绑定时的片段；它不在此刻时（如被分割），找同一时间线上含该目标的其他片段。
 * 此刻没有片段显示目标时，取时间上最近的一个，跟随者停在目标最后出现的位置。
 */
export function followHost(draft: Draft, sequenceId: string, follow: Pick<Follow, 'motionId' | 'clipId'>, timeMs: number, exceptId?: string): VideoClip | null {
  const motion = draft.motions[follow.motionId];
  if (!motion) return null;
  const tracks = tracksOf(draft, sequenceId), home = tracks.find((t) => t.clips.some((c) => c.id === follow.clipId));
  let best: VideoClip | null = null, bestScore = Infinity;
  for (const track of tracks) {
    if (track.type !== 'video') continue;
    for (const clip of track.clips) {
      if (clip.type !== 'video' || clip.id === exceptId || motionOverlap(clip, motion) <= 0) continue;
      const away = timeMs < clip.startMs ? clip.startMs - timeMs : timeMs >= clipEnd(clip) ? timeMs - clipEnd(clip) + 1 : 0;
      // 先比时间距离，再依次偏向原片段、原轨道
      const score = away * 4 + (clip.id === follow.clipId ? 0 : track === home ? 1 : 2);
      if (score < bestScore) { best = clip; bestScore = score; }
    }
  }
  return best;
}

/** 目标在画布上的位姿：x/y 归一化（边缘 ±0.5），size 为目标边长占画布短边的比例 */
export function targetOnCanvas(draft: Draft, sequenceId: string, follow: Pick<Follow, 'motionId' | 'clipId'>, timeMs: number, exceptId?: string, depth = 0): Anchor | null {
  const motion = draft.motions[follow.motionId], host = followHost(draft, sequenceId, follow, timeMs, exceptId), asset = host && draft.assets[host.assetId];
  if (!motion || !host || !asset?.width || !asset.height) return null;
  const at = Math.min(clipEnd(host) - 1, Math.max(host.startMs, timeMs)), { source } = host;
  const sourceMs = host.freezeMs ?? Math.min(source.startMs + source.durationMs - 1, Math.max(source.startMs, clipToSourceTime(host, localTime(draft, host, at))));
  const target = objectAt(motion, sourceMs);
  if (!target) return null;
  // 目标所在片段自己也可能在跟随别的目标；循环引用时到达深度上限即停止
  const shown = resolveAt(draft, sequenceId, host, at, depth + 1), size: Size = { width: asset.width, height: asset.height }, shift = stabilizeAt(draft, host, sourceMs), { canvas } = draft;
  const box = clipBox(shown, canvas, size);
  const place = (x: number, y: number) => {
    const p = sourceToPicture({ x, y }, shown, size, shift), q = rotatePoint({ x: p.x * box.width, y: p.y * box.height }, box.rotation);
    return { x: box.cx + q.x, y: box.cy + q.y };
  };
  // 用目标的两条边在画布上的实际长度与方向，缩放、拉伸、旋转、翻转自然都已计入
  const w = Math.max(1e-4, target.width), h = Math.max(1e-4, target.height), a = target.rotation;
  const center = place(target.x, target.y);
  const edge = (dx: number, dy: number) => { const v = rotatePoint({ x: dx * size.width, y: dy * size.height }, a), p = place(target.x + v.x / size.width, target.y + v.y / size.height); return { x: p.x - center.x, y: p.y - center.y }; };
  const along = edge(w, 0), across = edge(0, h);
  // 左右翻转后「正向」也随之反过来，倾斜角才与看到的一致
  const facing = shown.flip.horizontal ? { x: -along.x, y: -along.y } : along;
  return {
    x: center.x / canvas.width - 0.5, y: center.y / canvas.height - 0.5,
    size: Math.max(1e-5, Math.sqrt(Math.hypot(along.x, along.y) * Math.hypot(across.x, across.y)) / Math.min(canvas.width, canvas.height)),
    rotation: (Math.atan2(facing.y, facing.x) * 180) / Math.PI,
  };
}

/** 画布上的位姿 → 某片段画面内的位姿（蒙版坐标系）。clip 为已代入关键帧的片段，content 为素材显示尺寸 */
export function targetInPicture(target: Anchor, clip: PictureClip, canvas: Size, content: Size): Anchor {
  const box = clipBox(clip, canvas, content), p = toBoxSpace(box, { x: (target.x + 0.5) * canvas.width, y: (target.y + 0.5) * canvas.height });
  return { x: p.x / box.width, y: p.y / box.height, size: (target.size * Math.min(canvas.width, canvas.height)) / Math.sqrt(box.width * box.height), rotation: target.rotation - box.rotation };
}

const wrap = (degrees: number) => ((((degrees % 360) + 540) % 360) - 180);
/** 从绑定时到现在，目标移动、缩放、旋转了多少。frame 为坐标系的像素尺寸 */
function moved(follow: Follow, now: Anchor) {
  const { anchor } = follow;
  return { scale: follow.scale ? Math.min(50, Math.max(0.02, now.size / anchor.size)) : 1, rotation: follow.rotation ? wrap(now.rotation - anchor.rotation) : 0 };
}
/** 自身位置 → 跟随后的位置 */
function carry(p: { x: number; y: number }, follow: Follow, now: Anchor, frame: Size): { x: number; y: number } {
  const m = moved(follow, now), d = rotatePoint({ x: (p.x - follow.anchor.x) * frame.width, y: (p.y - follow.anchor.y) * frame.height }, m.rotation);
  return { x: now.x + (d.x * m.scale) / frame.width, y: now.y + (d.y * m.scale) / frame.height };
}
/** carry 的逆：画面上的位置 → 自身位置 */
function release(p: { x: number; y: number }, follow: Follow, now: Anchor, frame: Size): { x: number; y: number } {
  const m = moved(follow, now), d = rotatePoint({ x: (p.x - now.x) * frame.width, y: (p.y - now.y) * frame.height }, -m.rotation);
  return { x: follow.anchor.x + d.x / m.scale / frame.width, y: follow.anchor.y + d.y / m.scale / frame.height };
}
/** 片段自身的变换 → 跟随目标后在画面上的变换 */
export function followTransform(own: Transform, follow: Follow, now: Anchor, canvas: Size): Transform {
  const m = moved(follow, now);
  return { ...own, ...carry(own, follow, now, canvas), scale: own.scale * m.scale, rotation: own.rotation + m.rotation };
}
/** 上式的逆：在画布上拖动跟随中的片段时，把想要的画面位置换算回应写入草稿的自身变换 */
export function ownTransform(shown: Transform, follow: Follow, now: Anchor, canvas: Size): Transform {
  const m = moved(follow, now);
  return { ...shown, ...release(shown, follow, now, canvas), scale: shown.scale / m.scale, rotation: shown.rotation - m.rotation };
}
type MaskBox = Pick<Mask, 'x' | 'y' | 'width' | 'height' | 'rotation'>;
/** 蒙版自身位置 → 跟随后的位置。frame 为片段画面的像素尺寸（只用到宽高比） */
export function followMask<M extends MaskBox>(own: M, follow: Follow, now: Anchor, frame: Size): M {
  const m = moved(follow, now);
  return { ...own, ...carry(own, follow, now, frame), width: own.width * m.scale, height: own.height * m.scale, rotation: own.rotation + m.rotation };
}
export function ownMask<M extends MaskBox>(shown: M, follow: Follow, now: Anchor, frame: Size): M {
  const m = moved(follow, now);
  return { ...shown, ...release(shown, follow, now, frame), width: shown.width / m.scale, height: shown.height / m.scale, rotation: shown.rotation - m.rotation };
}

/** 画面类片段的素材显示尺寸；复合片段为画布 */
export function pictureSize(draft: Draft, clip: Clip): Size {
  const asset = 'assetId' in clip ? draft.assets[clip.assetId] : undefined;
  return asset?.width && asset.height ? { width: asset.width, height: asset.height } : { width: draft.canvas.width, height: draft.canvas.height };
}
/** 蒙版所跟随的目标此刻在片段画面中的位姿。shown 为 resolveClip 的结果 */
export function maskTarget(draft: Draft, sequenceId: string, shown: PictureClip, follow: Follow, timeMs: number, depth = 0): { now: Anchor; frame: Size } | null {
  const target = targetOnCanvas(draft, sequenceId, follow, timeMs, undefined, depth);
  if (!target) return null;
  const content = pictureSize(draft, shown), box = clipBox(shown, draft.canvas, content);
  return { now: targetInPicture(target, shown, draft.canvas, content), frame: { width: box.width, height: box.height } };
}

/** 去掉过期引用：运动数据已删除时视为未跟随 */
const live = (draft: Draft, follow: Follow | null | undefined): Follow | null => (follow && draft.motions[follow.motionId] ? follow : null);

function resolveAt<C extends Clip>(draft: Draft, sequenceId: string, clip: C, timeMs: number, depth: number): C {
  let shown: Clip = evaluateClip<Clip>(clip, localTime(draft, clip, timeMs));
  if (depth > MAX_DEPTH || !isVisualClip(shown)) return shown as C;
  const follow = live(draft, shown.follow), target = follow && targetOnCanvas(draft, sequenceId, follow, timeMs, clip.id, depth);
  if (follow && target) shown = { ...shown, transform: followTransform(shown.transform, follow, target, draft.canvas) } as VisualClip;
  // depth > 0 时只为求位姿，用不到蒙版
  if (depth === 0 && isPictureClip(shown) && shown.masks.some((m) => m.enabled && live(draft, m.follow))) {
    const host = shown;
    shown = { ...host, masks: host.masks.map((m) => {
      const f = m.enabled ? live(draft, m.follow) : null, at = f && maskTarget(draft, sequenceId, host, f, timeMs);
      return f && at ? followMask(m, f, at.now, at.frame) : m;
    }) } as PictureClip;
  }
  return shown as C;
}
/**
 * 片段在某时刻显示出来的样子：代入关键帧，再加上跟随目标造成的移动。渲染、画布手柄、命中判断都用它。
 * timeMs 为片段所在时间线的时刻。没有关键帧也没有跟随时原样返回。
 */
export const resolveClip = <C extends Clip>(draft: Draft, sequenceId: string, clip: C, timeMs: number): C => resolveAt(draft, sequenceId, clip, timeMs, 0);

/** 某个片段画面里出现过的已跟踪目标 */
export const objectsIn = (draft: Draft, clip: Clip): Motion[] => Object.values(draft.motions).filter((m) => m.kind === 'object' && motionOverlap(clip, m) > 0);
