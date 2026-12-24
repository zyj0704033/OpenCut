import { ease } from './easing.ts';
import {
  BeautySchema, ColorAdjustSchema, HslSchema, WheelsSchema,
  type AnimationRef, type AnimationSlot, type Clip, type Keyframe, type TimedClip, isVisualClip,
} from './schema/index.ts';
import { keyframesOf, readProperty } from './properties.ts';
import type { ResourceCatalog } from './catalog/catalog.ts';

/** 关键帧序列（按 timeMs 递增）在某时刻的值；首帧之前、末帧之后保持端点值。 */
export function sampleKeyframes(frames: readonly Keyframe[], localMs: number): number {
  const first = frames[0]!, last = frames[frames.length - 1]!;
  if (localMs <= first.timeMs) return first.value;
  if (localMs >= last.timeMs) return last.value;
  let i = 0;
  while (frames[i + 1]!.timeMs <= localMs) i++;
  const a = frames[i]!, b = frames[i + 1]!;
  return a.value + (b.value - a.value) * ease(a.easing, (localMs - a.timeMs) / (b.timeMs - a.timeMs));
}

/** 某属性在片段内时刻的数值（关键帧优先，否则静态值，再否则默认值）。 */
export function evaluateProperty(clip: Clip, path: string, localMs: number, catalog?: ResourceCatalog): number {
  const frames = keyframesOf(clip, path);
  if (frames?.length) return sampleKeyframes(frames, localMs);
  const value = readProperty(clip, path, catalog);
  return typeof value === 'number' ? value : 0;
}

const CONTAINERS: Record<string, unknown> = {
  beauty: BeautySchema.parse({}), color: ColorAdjustSchema.parse({}), 'color.hsl': HslSchema.parse({}), 'color.wheels': WheelsSchema.parse({}),
};
function assign(node: unknown, keys: string[], at: number, value: number): unknown {
  if (at === keys.length) return value;
  const key = keys[at]!;
  if (Array.isArray(node)) return node.map((item: { id?: string }) => (item.id === key ? assign(item, keys, at + 1, value) : item));
  const source = node ?? CONTAINERS[keys.slice(0, at).join('.')];
  // 对应功能已被移除（如蒙版），残留关键帧不生效
  if (!source || typeof source !== 'object') return node;
  return { ...source, [key]: assign((source as Record<string, unknown>)[key], keys, at + 1, value) };
}

/** 求出片段在某时刻的静态快照：所有关键帧已代入。没有关键帧时原样返回。 */
export function evaluateClip<C extends Clip>(clip: C, localMs: number): C {
  let result: unknown = clip;
  for (const path in clip.keyframes) result = assign(result, path.split('.'), 0, sampleKeyframes(clip.keyframes[path]!, localMs));
  return result as C;
}

// ---------- 动画 ----------

export interface ActiveAnimation {
  slot: AnimationSlot;
  ref: AnimationRef;
  /** in/out：整段动画的线性进度 0..1；loop：当前周期内的相位 0..1 */
  progress: number;
  /** 动画开始至今的毫秒 */
  elapsedMs: number;
  /** 实际时长；入场与出场合计超过片段时长时按比例压缩 */
  durationMs: number;
}

/** 因紧邻转场而让位、不播放的动画，由 replacedAnimations 得出 */
export interface ReplacedAnimations { in: boolean; out: boolean }

/** 当前生效的入场、出场、循环动画。循环动画在入场结束后开始、出场开始时停止。 */
export function activeAnimations(clip: Clip, localMs: number, replaced?: ReplacedAnimations): ActiveAnimation[] {
  if (!isVisualClip(clip)) return [];
  const { loop } = clip.animations, enter = replaced?.in ? null : clip.animations.in, exit = replaced?.out ? null : clip.animations.out;
  if (!enter && !exit && !loop) return [];
  let inMs = enter?.durationMs ?? 0, outMs = exit?.durationMs ?? 0;
  const squeeze = Math.min(1, clip.durationMs / Math.max(1, inMs + outMs));
  inMs *= squeeze; outMs *= squeeze;
  const outStart = clip.durationMs - outMs;
  const active: ActiveAnimation[] = [];
  if (enter && localMs < inMs) active.push({ slot: 'in', ref: enter, elapsedMs: localMs, durationMs: inMs, progress: Math.max(0, localMs / inMs) });
  if (loop && localMs >= inMs && localMs < outStart) {
    const elapsed = localMs - inMs;
    active.push({ slot: 'loop', ref: loop, elapsedMs: elapsed, durationMs: loop.durationMs, progress: (elapsed % loop.durationMs) / loop.durationMs });
  }
  if (exit && localMs >= outStart) {
    const elapsed = localMs - outStart;
    active.push({ slot: 'out', ref: exit, elapsedMs: elapsed, durationMs: outMs, progress: Math.min(1, elapsed / outMs) });
  }
  return active;
}

// ---------- 音量 ----------

/** 片段在某时刻的线性增益：音量关键帧 × 淡入淡出 × 静音。skip 为由转场交叉淡化接管的一侧，不再叠加淡入淡出 */
export function evaluateGain(clip: TimedClip, localMs: number, skip?: { in: boolean; out: boolean }): number {
  const { audio } = clip;
  if (audio.muted || localMs < 0 || localMs > clip.durationMs) return 0;
  let gain = evaluateProperty(clip, 'audio.volume', localMs);
  if (audio.fadeInMs > 0 && !skip?.in) gain *= Math.min(1, localMs / audio.fadeInMs);
  if (audio.fadeOutMs > 0 && !skip?.out) gain *= Math.min(1, (clip.durationMs - localMs) / audio.fadeOutMs);
  return gain;
}
