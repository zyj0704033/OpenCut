import type { CurvePoint } from '@opencut/core';

const clamp = (v: number) => Math.min(1, Math.max(0, v));

/** 单调三次插值（Fritsch–Carlson），与渲染器的曲线定义一致；首尾点之外取端点值 */
export function sampleCurve(points: readonly CurvePoint[], x: number): number {
  const n = points.length, first = points[0]!, last = points[n - 1]!;
  if (x <= first.x) return first.y;
  if (x >= last.x) return last.y;
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) slope.push((points[i + 1]!.y - points[i]!.y) / Math.max(1e-6, points[i + 1]!.x - points[i]!.x));
  const m = points.map((_, i) => (i === 0 ? slope[0]! : i === n - 1 ? slope[n - 2]! : slope[i - 1]! * slope[i]! <= 0 ? 0 : (slope[i - 1]! + slope[i]!) / 2));
  for (let i = 0; i < n - 1; i++) {
    const d = slope[i]!;
    if (d === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i]! / d, b = m[i + 1]! / d, s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d; m[i + 1] = t * b * d; }
  }
  let i = 0;
  while (x > points[i + 1]!.x) i++;
  const a = points[i]!, b = points[i + 1]!, h = Math.max(1e-6, b.x - a.x), t = (x - a.x) / h, t2 = t * t, t3 = t2 * t;
  return clamp((2 * t3 - 3 * t2 + 1) * a.y + (t3 - 2 * t2 + t) * h * m[i]! + (-2 * t3 + 3 * t2) * b.y + (t3 - t2) * h * m[i + 1]!);
}

const GAP = 0.02;
/** 移动控制点；端点也可水平移动，但始终保持先后顺序 */
export function movePoint(points: readonly CurvePoint[], index: number, to: CurvePoint): CurvePoint[] {
  const lo = index > 0 ? points[index - 1]!.x + GAP : 0, hi = index < points.length - 1 ? points[index + 1]!.x - GAP : 1;
  return points.map((p, i) => (i === index ? { x: Math.min(hi, Math.max(lo, clamp(to.x))), y: clamp(to.y) } : p));
}
/** 插入控制点，返回新列表与其下标；离已有点太近或数量已满时返回该点 */
export function insertPoint(points: readonly CurvePoint[], at: CurvePoint, max = 16): { points: CurvePoint[]; index: number } {
  const near = points.findIndex((p) => Math.abs(p.x - at.x) < GAP);
  if (near >= 0 || points.length >= max) return { points: [...points], index: Math.max(0, near) };
  const index = points.findIndex((p) => p.x > at.x), i = index < 0 ? points.length : index;
  return { points: [...points.slice(0, i), { x: clamp(at.x), y: clamp(at.y) }, ...points.slice(i)], index: i };
}
export const isLinearCurve = (points: readonly CurvePoint[]): boolean => points.every((p) => Math.abs(p.x - p.y) < 1e-4) && points[0]!.x === 0 && points[points.length - 1]!.x === 1;
