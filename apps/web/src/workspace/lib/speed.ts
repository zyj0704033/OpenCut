import { MAX_RATE, MIN_RATE, clipRateAt, clipToSourceTime, sourceToClipTime, sourceToTimelineDuration, type Speed, type TimedClip } from '@opencut/core';

export interface RatePoint { x: number; rate: number }
export const CURVE_MAX_RATE = 10;
const GAP = 0.01;
const clampRate = (r: number) => Math.min(CURVE_MAX_RATE, Math.max(MIN_RATE, r));

/** 曲线纵轴：0.1x..10x 对数分布，1x 在正中 */
export const rateToY = (rate: number): number => (Math.log10(clampRate(rate)) + 1) / 2;
export const yToRate = (y: number): number => {
  const rate = 10 ** (Math.min(1, Math.max(0, y)) * 2 - 1);
  // 靠近原速时吸附，方便归位
  return Math.abs(rate - 1) < 0.06 ? 1 : Math.round(clampRate(rate) * 100) / 100;
};
/** 常规变速滑杆刻度：0.1x..100x 对数分布 */
export const speedScale = {
  toPosition: (v: number) => Math.log(v / MIN_RATE) / Math.log(MAX_RATE / MIN_RATE),
  toValue: (p: number) => { const v = MIN_RATE * (MAX_RATE / MIN_RATE) ** p; return v < 10 ? Math.round(v * 10) / 10 : Math.round(v); },
};

/** 片段可见区间内的曲线控制点，按观看顺序（倒放时从素材尾到头），首尾恒为 0 和 1 */
export function curvePoints(clip: Pick<TimedClip, 'source' | 'speed' | 'reversed'>): RatePoint[] {
  if (clip.speed.mode !== 'curve') return [{ x: 0, rate: 1 }, { x: 1, rate: 1 }];
  const { startMs, durationMs } = clip.source;
  const rateAt = (sourceMs: number) => clampRate(clipRateAt(clip, sourceToClipTime(clip, sourceMs)));
  const toX = (sourceMs: number) => { const p = (sourceMs - startMs) / durationMs; return clip.reversed ? 1 - p : p; };
  const inner = clip.speed.points.map((p) => ({ x: toX(p.sourceMs), rate: p.rate })).filter((p) => p.x > GAP / 2 && p.x < 1 - GAP / 2);
  const [head, tail] = clip.reversed ? [startMs + durationMs, startMs] : [startMs, startMs + durationMs];
  const round = (p: RatePoint) => ({ x: Math.round(p.x * 1e4) / 1e4, rate: Math.round(p.rate * 100) / 100 });
  return [{ x: 0, rate: rateAt(head) }, ...inner.sort((a, b) => a.x - b.x), { x: 1, rate: rateAt(tail) }].map(round);
}
export function moveRatePoint(points: readonly RatePoint[], index: number, to: RatePoint): RatePoint[] {
  const edge = index === 0 ? 0 : index === points.length - 1 ? 1 : null;
  const x = edge ?? Math.min(points[index + 1]!.x - GAP, Math.max(points[index - 1]!.x + GAP, to.x));
  return points.map((p, i) => (i === index ? { x, rate: clampRate(to.rate) } : p));
}
export function insertRatePoint(points: readonly RatePoint[], at: RatePoint): { points: RatePoint[]; index: number } | null {
  if (points.length >= 32 || points.some((p) => Math.abs(p.x - at.x) < GAP * 2)) return null;
  const index = points.findIndex((p) => p.x > at.x);
  return { points: [...points.slice(0, index), { x: at.x, rate: clampRate(at.rate) }, ...points.slice(index)], index };
}
/** 曲线上某处的速率（点间平滑过渡，与 core 的变速映射一致） */
export function rateAtX(points: readonly RatePoint[], x: number): number {
  let i = 0;
  while (i < points.length - 2 && points[i + 1]!.x <= x) i++;
  const a = points[i]!, b = points[i + 1]!, p = Math.min(1, Math.max(0, (x - a.x) / Math.max(1e-6, b.x - a.x)));
  return a.rate + (b.rate - a.rate) * p * p * (3 - 2 * p);
}
/** 播放头在曲线横轴上的位置；不在片段内时为 null */
export function playheadX(clip: TimedClip, timeMs: number): number | null {
  const local = timeMs - clip.startMs;
  if (local < 0 || local > clip.durationMs) return null;
  const p = (clipToSourceTime(clip, local) - clip.source.startMs) / clip.source.durationMs;
  return Math.min(1, Math.max(0, clip.reversed ? 1 - p : p));
}
export function curveDuration(clip: Pick<TimedClip, 'source'>, points: readonly RatePoint[]): number {
  const { startMs, durationMs } = clip.source;
  const speed: Speed = { mode: 'curve', presetId: null, points: points.map((p) => ({ sourceMs: startMs + p.x * durationMs, rate: p.rate })) };
  return sourceToTimelineDuration(clip.source, speed);
}
