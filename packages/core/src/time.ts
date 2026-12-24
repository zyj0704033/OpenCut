import type { Clip, Draft, Sequence, Speed, SourceRange, TimedClip } from './schema/index.ts';

// ---------- 帧网格 ----------

export const frameToMs = (frame: number, fps: number): number => Math.round((frame * 1000) / fps);
/** 该时刻所在的帧号（显示中的帧）。帧网格上的毫秒值经过取整，因此留半毫秒容差。 */
export const msToFrame = (ms: number, fps: number): number => Math.floor(((ms + 0.5) * fps) / 1000 + 1e-9);
export const nearestFrame = (ms: number, fps: number): number => Math.round((ms * fps) / 1000);
/** 对齐到最近的帧。 */
export const alignToFrame = (ms: number, fps: number): number => Math.max(0, frameToMs(nearestFrame(ms, fps), fps));

/** 从 startMs 起、与 durationMs 帧数相同的时长（位置不同，同样帧数的毫秒数可能差 1）。至少一帧。 */
export function alignedDuration(startMs: number, durationMs: number, fps: number): number {
  const first = nearestFrame(startMs, fps);
  const frames = Math.max(1, nearestFrame(durationMs, fps));
  return frameToMs(first + frames, fps) - frameToMs(first, fps);
}

/** 帧网格上的毫秒值还原为精确时刻，避免 33ms 与 33.33ms 之差导致取错素材帧 */
export function exactMs(ms: number, fps: number): number {
  const n = Math.round((ms * fps) / 1000);
  return frameToMs(n, fps) === ms ? (n * 1000) / fps : ms;
}
/** 所在时间线的时刻 → 片段内的精确时刻（浮点） */
export const localTime = (draft: Pick<Draft, 'canvas'>, clip: Pick<Clip, 'startMs'>, timeMs: number): number =>
  exactMs(timeMs, draft.canvas.fps) - exactMs(clip.startMs, draft.canvas.fps);

/**
 * 取素材帧的统一规则：显示时间戳 <= sourceMs + 该容差 的最后一帧。素材入点是整数毫秒，必须容忍取整误差。
 */
export const FRAME_TOLERANCE_MS = 0.75;

/** HH:MM:SS:FF */
export function formatTimecode(ms: number, fps: number): string {
  const nominal = Math.round(fps);
  const total = msToFrame(Math.max(0, ms), fps);
  const seconds = Math.floor(total / nominal);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(seconds / 3600))}:${p(Math.floor(seconds / 60) % 60)}:${p(seconds % 60)}:${p(total % nominal)}`;
}

/** 12.3s / 1:02.3，用于摘要与提示文字 */
export function formatSeconds(ms: number): string {
  const s = Math.round(ms / 10) / 100;
  if (s < 60) return `${s}s`;
  const rest = Math.round((s % 60) * 100) / 100;
  return `${Math.floor(s / 60)}:${rest < 10 ? '0' : ''}${rest}`;
}

// ---------- 变速 ----------

/** 素材时间与播放耗时的双向映射，定义在整条素材时间轴上（可外推到选区之外，供转场取用余量）。 */
interface RateMap {
  /** 从参考点播放到素材时刻 s 所需毫秒 */
  elapsed(s: number): number;
  sourceAt(elapsed: number): number;
  rateAt(s: number): number;
}

const SUBDIVISIONS = 24;
const curveCache = new WeakMap<object, RateMap>();

function buildCurve(input: { sourceMs: number; rate: number }[]): RateMap {
  const points = [...input].sort((a, b) => a.sourceMs - b.sourceMs);
  const s: number[] = [], r: number[] = [], t: number[] = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!, b = points[i + 1];
    if (!b) { s.push(a.sourceMs); r.push(a.rate); break; }
    if (b.sourceMs - a.sourceMs < 1e-6) continue;
    for (let k = 0; k < SUBDIVISIONS; k++) {
      const p = k / SUBDIVISIONS;
      s.push(a.sourceMs + (b.sourceMs - a.sourceMs) * p);
      r.push(a.rate + (b.rate - a.rate) * p * p * (3 - 2 * p));
    }
  }
  // 每小段速率线性变化，耗时有解析解，正反映射互为精确逆
  const span = (ds: number, r0: number, r1: number) =>
    Math.abs(r1 - r0) < 1e-9 ? ds / r0 : (ds / (r1 - r0)) * Math.log(r1 / r0);
  t.push(0);
  for (let i = 1; i < s.length; i++) t.push(t[i - 1]! + span(s[i]! - s[i - 1]!, r[i - 1]!, r[i]!));
  const last = s.length - 1;
  const locate = (list: number[], value: number) => {
    let lo = 0, hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (list[mid]! <= value) lo = mid; else hi = mid; }
    return lo;
  };
  const rateAt = (x: number) => {
    if (x <= s[0]!) return r[0]!;
    if (x >= s[last]!) return r[last]!;
    const i = locate(s, x);
    return r[i]! + ((r[i + 1]! - r[i]!) * (x - s[i]!)) / (s[i + 1]! - s[i]!);
  };
  return {
    rateAt,
    elapsed(x) {
      if (x <= s[0]!) return (x - s[0]!) / r[0]!;
      if (x >= s[last]!) return t[last]! + (x - s[last]!) / r[last]!;
      const i = locate(s, x);
      return t[i]! + span(x - s[i]!, r[i]!, rateAt(x));
    },
    sourceAt(e) {
      if (e <= 0) return s[0]! + e * r[0]!;
      if (e >= t[last]!) return s[last]! + (e - t[last]!) * r[last]!;
      const i = locate(t, e);
      const slope = (r[i + 1]! - r[i]!) / (s[i + 1]! - s[i]!);
      const dt = e - t[i]!;
      if (Math.abs(slope) < 1e-12) return s[i]! + dt * r[i]!;
      return s[i]! + (r[i]! * (Math.exp(slope * dt) - 1)) / slope;
    },
  };
}

function rateMap(speed: Speed): RateMap {
  if (speed.mode === 'constant') {
    const rate = speed.rate;
    return { elapsed: (s) => s / rate, sourceAt: (e) => e * rate, rateAt: () => rate };
  }
  // 只缓存冻结对象：命令执行中的可变草稿不能缓存
  if (!Object.isFrozen(speed)) return buildCurve(speed.points);
  let map = curveCache.get(speed);
  if (!map) curveCache.set(speed, (map = buildCurve(speed.points)));
  return map;
}

export type Timing = Pick<TimedClip, 'source' | 'speed' | 'reversed'>;

/** 播完一段素材选区需要的时间线时长（浮点毫秒，未对齐帧）。 */
export function sourceToTimelineDuration(source: SourceRange, speed: Speed): number {
  const map = rateMap(speed);
  return map.elapsed(source.startMs + source.durationMs) - map.elapsed(source.startMs);
}

/** 片段内时刻 → 素材时刻（浮点）。localMs 可小于 0 或超过片段时长，得到选区外的素材位置；不做素材边界截断。 */
export function clipToSourceTime(timing: Timing, localMs: number): number {
  const map = rateMap(timing.speed);
  const { startMs, durationMs } = timing.source;
  return timing.reversed
    ? map.sourceAt(map.elapsed(startMs + durationMs) - localMs)
    : map.sourceAt(map.elapsed(startMs) + localMs);
}

/** 素材时刻 → 片段内时刻（浮点），clipToSourceTime 的逆。 */
export function sourceToClipTime(timing: Timing, sourceMs: number): number {
  const map = rateMap(timing.speed);
  const { startMs, durationMs } = timing.source;
  return timing.reversed
    ? map.elapsed(startMs + durationMs) - map.elapsed(sourceMs)
    : map.elapsed(sourceMs) - map.elapsed(startMs);
}

/** 片段内某时刻的播放速率（正数，倒放也为正）。 */
export const clipRateAt = (timing: Timing, localMs: number): number =>
  rateMap(timing.speed).rateAt(clipToSourceTime(timing, localMs));

/** 平均倍速，用于界面显示 */
export const averageRate = (timing: Timing): number =>
  timing.source.durationMs / Math.max(1, sourceToTimelineDuration(timing.source, timing.speed));

// ---------- 范围 ----------

export const clipEnd = (c: Pick<Clip, 'startMs' | 'durationMs'>): number => c.startMs + c.durationMs;
export const contains = (c: Pick<Clip, 'startMs' | 'durationMs'>, ms: number): boolean => ms >= c.startMs && ms < clipEnd(c);

export function sequenceDuration(sequence: Pick<Sequence, 'tracks'>): number {
  let end = 0;
  for (const track of sequence.tracks) {
    const last = track.clips[track.clips.length - 1];
    if (last) end = Math.max(end, clipEnd(last));
  }
  return end;
}
