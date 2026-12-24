import type { Pair } from './flow.ts';

/** 相似变换：u = a·x − b·y + tx，v = b·x + a·y + ty。y 向下，因此正角度为顺时针 */
export interface Similarity { a: number; b: number; tx: number; ty: number }
export const IDENTITY: Readonly<Similarity> = { a: 1, b: 0, tx: 0, ty: 0 };
export const scaleOf = (s: Similarity): number => Math.hypot(s.a, s.b);
export const angleOf = (s: Similarity): number => (Math.atan2(s.b, s.a) * 180) / Math.PI;
export const apply = (s: Similarity, x: number, y: number): { x: number; y: number } => ({ x: s.a * x - s.b * y + s.tx, y: s.b * x + s.a * y + s.ty });

/** 加权最小二乘 */
function solve(pairs: readonly Pair[], weight: (i: number) => number): Similarity | null {
  let w = 0, mx = 0, my = 0, mu = 0, mv = 0;
  pairs.forEach((p, i) => { const k = weight(i); w += k; mx += k * p.x; my += k * p.y; mu += k * p.u; mv += k * p.v; });
  if (w <= 0) return null;
  mx /= w; my /= w; mu /= w; mv /= w;
  let n = 0, c = 0, s = 0;
  pairs.forEach((p, i) => { const k = weight(i), x = p.x - mx, y = p.y - my, u = p.u - mu, v = p.v - mv; n += k * (x * x + y * y); c += k * (x * u + y * v); s += k * (x * v - y * u); });
  if (n < 1e-6) return { a: 1, b: 0, tx: mu - mx, ty: mv - my };
  const a = c / n, b = s / n;
  return { a, b, tx: mu - a * mx + b * my, ty: mv - b * mx - a * my };
}

export interface Fit { motion: Similarity; inliers: number[]; /** 得到支持的权重占比 0..1 */ support: number }
/**
 * 从含有错误与独立运动物体的匹配中，找出得到最多支持的整体运动。
 * weight 为各点的话语权：镜头分析按画面格子计票，走动的人再大也只占几格；目标跟踪偏向框中心。
 */
export function fitMotion(pairs: readonly Pair[], options: { tolerance: number; weight?: (p: Pair, i: number) => number; cell?: (p: Pair) => number; rounds?: number; maxScale?: number }): Fit | null {
  const n = pairs.length, { tolerance, cell, rounds = 160, maxScale = 1.35 } = options;
  if (n < 3) return null;
  const weights = pairs.map((p, i) => options.weight?.(p, i) ?? 1), cells = cell ? pairs.map(cell) : null, votes = new Float32Array(cells ? Math.max(...cells) + 1 : 0);
  const total = cells ? new Set(cells).size : weights.reduce((a, b) => a + b, 0);
  // 固定的随机序列：同一素材每次分析结果一致
  let seed = 0x2f6e2b1;
  const random = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 4294967296; };
  const errorOf = (m: Similarity, p: Pair) => Math.hypot(m.a * p.x - m.b * p.y + m.tx - p.u, m.b * p.x + m.a * p.y + m.ty - p.v);
  const tally = (m: Similarity) => {
    let score = 0;
    if (cells) {
      votes.fill(0);
      for (let i = 0; i < n; i++) { const e = errorOf(m, pairs[i]!); if (e < tolerance) votes[cells[i]!] = Math.max(votes[cells[i]!]!, 1 - (e / tolerance) ** 2); }
      for (const v of votes) score += v;
    }
    else pairs.forEach((p, i) => { const e = errorOf(m, p); if (e < tolerance) score += weights[i]! * (1 - (e / tolerance) ** 2); });
    return score;
  };
  let best: Similarity | null = null, bestScore = 0;
  for (let k = 0; k < rounds; k++) {
    const i = Math.floor(random() * n), j = Math.floor(random() * n), p = pairs[i]!, q = pairs[j]!;
    if (i === j || (p.x - q.x) ** 2 + (p.y - q.y) ** 2 < 100) continue;
    const m = solve([p, q], () => 1);
    if (!m || scaleOf(m) > maxScale || scaleOf(m) < 1 / maxScale) continue;
    const score = tally(m);
    if (score > bestScore) { best = m; bestScore = score; }
  }
  if (!best) return null;
  let motion = best;
  // 在支持者上反复加权求精，离得越远说话越轻
  for (let k = 0; k < 6; k++) {
    const m = solve(pairs, (i) => { const e = errorOf(motion, pairs[i]!) / tolerance; return e < 1 ? weights[i]! * (1 - e * e) ** 2 : 0; });
    if (!m) break;
    motion = m;
  }
  const inliers = pairs.flatMap((p, i) => (errorOf(motion, p) < tolerance ? [i] : []));
  if (inliers.length < 3) return null;
  return { motion, inliers, support: (cells ? new Set(inliers.map((i) => cells[i]!)).size : inliers.reduce((s, i) => s + weights[i]!, 0)) / Math.max(1e-6, total) };
}
