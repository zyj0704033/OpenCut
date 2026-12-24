import type { ObjectSample } from '@opencut/core';
import { WEAK, settle } from './track.ts';

/** 归一化到画面 0..1；score 低于 WEAK 表示这一帧看不清目标 */
export interface Sample extends ObjectSample { score: number }
export interface Route { first: number; samples: ObjectSample[]; lost: { startMs: number; endMs: number; message: string } | null }

const clock = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;
/**
 * 把逐帧结果整理成连续轨迹：中途短暂遮挡用前后位置补上，两端看不到的部分去掉，最后去抖。
 * 起点之后几乎立刻就跟不上时返回 null。
 */
export function assemble(found: ReadonlyMap<number, Sample>, { origin, first, last, stepMs }: { origin: number; first: number; last: number; stepMs: number }): Route | null {
  const seen = (i: number) => (found.get(i)?.score ?? 0) >= WEAK;
  let from = origin, to = origin;
  for (let i = origin; i <= last; i++) if (seen(i)) to = i;
  for (let i = origin; i >= first; i--) if (seen(i)) from = i;
  const wanted = last - first + 1, got = to - from + 1;
  // 至少跟住 5 帧才算跟上；素材本来就很短的除外
  if (got < Math.min(5, wanted)) return null;
  const raw: ObjectSample[] = [];
  for (let i = from; i <= to; i++) {
    if (seen(i)) { raw.push(found.get(i)!); continue; }
    let a = i - 1, b = i + 1;
    while (!seen(a)) a--;
    while (!seen(b)) b++;
    const p = found.get(a)!, q = found.get(b)!, gap = b - a, t = (i - a) / gap, mix = (k: keyof ObjectSample) => p[k] + (q[k] - p[k]) * t;
    // 位置按进出遮挡时的速度平滑相接
    const speed = (at: number, by: number, k: 'x' | 'y') => (seen(at + by) ? (found.get(at + by)![k] - found.get(at)![k]) / by : (q[k] - p[k]) / gap);
    const glide = (k: 'x' | 'y') => { const u = 1 - t; return u * u * (1 + 2 * t) * p[k] + t * t * (3 - 2 * t) * q[k] + t * u * u * gap * speed(a, -3, k) - t * t * u * gap * speed(b, 3, k); };
    raw.push({ x: glide('x'), y: glide('y'), width: mix('width'), height: mix('height'), rotation: mix('rotation') });
  }
  // 大小和角度变化慢，去抖可以更强
  const channel = (k: keyof ObjectSample, radius: number) => settle(raw.map((s) => s[k]), radius), x = channel('x', 3), y = channel('y', 3), width = channel('width', 6), height = channel('height', 6), rotation = channel('rotation', 5);
  const samples = raw.map((_, i) => ({ x: x[i]!, y: y[i]!, width: width[i]!, height: height[i]!, rotation: rotation[i]! }));
  // 首尾差一两帧看不出来，不必提示
  const early = from - first > 2, late = last - to > 2;
  const why = (s: ObjectSample) => (s.x - s.width * 0.6 < 0 || s.x + s.width * 0.6 > 1 || s.y - s.height * 0.6 < 0 || s.y + s.height * 0.6 > 1 ? '离开了画面' : '被挡住或变得认不出');
  const message = early && late ? `只跟踪到 ${clock(from * stepMs)}–${clock((to + 1) * stepMs)}，此外目标${why(samples.at(-1)!)}` : late ? `目标在 ${clock((to + 1) * stepMs)} 处${why(samples.at(-1)!)}，跟踪到此为止` : `目标在 ${clock(from * stepMs)} 之前${why(samples[0]!)}，从这里开始跟踪`;
  return { first: from, samples, lost: early || late ? { startMs: Math.round(from * stepMs), endMs: Math.round((to + 1) * stepMs), message: `${message}（素材时间）` } : null };
}
