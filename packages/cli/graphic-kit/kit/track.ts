import { clamp, lerp } from './math.ts';
import type { Rect } from './place.ts';

/** 目标的中心与大小。坐标 0..1，占画布宽高，左上角为原点；ms 相对片段开头 */
export interface TrackPoint { ms: number; x: number; y: number; w: number; h: number }

/** 抹平跟踪的细碎抖动。标注抖一下比偏一点更难看 */
export function smoothTrack(points: readonly TrackPoint[], windowMs = 240): TrackPoint[] {
  return points.map((p) => {
    let n = 0; const s = { x: 0, y: 0, w: 0, h: 0 }, reach = Math.min(windowMs, p.ms - points[0]!.ms, points.at(-1)!.ms - p.ms) + 0.5;
    for (const q of points) { const k = 1 - Math.abs(q.ms - p.ms) / reach; if (k > 0) { n += k; s.x += q.x * k; s.y += q.y * k; s.w += q.w * k; s.h += q.h * k; } }
    return n ? { ms: p.ms, x: s.x / n, y: s.y / n, w: s.w / n, h: s.h / n } : { ...p };
  });
}
/** 某一刻目标的中心与大小（像素）。点与点之间走平滑曲线，两端停住 */
export function trackAt(points: readonly TrackPoint[], ms: number, stage: { w: number; h: number }): Rect {
  const last = points.length - 1; if (last < 0) return { x: stage.w / 2, y: stage.h / 2, w: 0, h: 0 };
  const i = clamp(points.findIndex((p) => p.ms > ms) - 1, 0, last), at = ms >= points[last]!.ms ? last : i, P = (k: number) => points[clamp(k, 0, last)]!;
  const a = P(at), b = P(at + 1), t = b.ms > a.ms ? clamp((ms - a.ms) / (b.ms - a.ms)) : 0;
  const curve = (key: 'x' | 'y') => { const p0 = P(at - 1)[key], p1 = a[key], p2 = b[key], p3 = P(at + 2)[key]; return 0.5 * (2 * p1 + (p2 - p0) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (3 * p1 - p0 - 3 * p2 + p3) * t ** 3); };
  return { x: curve('x') * stage.w, y: curve('y') * stage.h, w: lerp(a.w, b.w, t) * stage.w, h: lerp(a.h, b.h, t) * stage.h };
}
