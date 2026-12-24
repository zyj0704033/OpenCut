import type { CameraStep } from '@opencut/core';
import { findSpots, followAll, type Spot } from './flow.ts';
import { angleOf, apply, fitMotion, scaleOf, type Similarity } from './fit.ts';
import { pyramid, type Gray } from './image.ts';

const COLS = 8, ROWS = 6;
const still = (): CameraStep => ({ x: 0, y: 0, rotation: 0, scale: 1 });

/** 缩到 32×18 的平均亮度，用来判断画面是否整个换了 */
function thumbnail(g: Gray): Float32Array {
  const out = new Float32Array(32 * 18), n = new Float32Array(32 * 18);
  for (let y = 0; y < g.height; y += 2) for (let x = 0; x < g.width; x += 2) { const i = Math.floor((y / g.height) * 18) * 32 + Math.floor((x / g.width) * 32); out[i]! += g.data[y * g.width + x]!; n[i]!++; }
  for (let i = 0; i < out.length; i++) out[i]! /= Math.max(1, n[i]!);
  return out;
}

/** 逐帧输入画面，估计镜头自身的运动 */
export class CameraEstimator {
  private last: { levels: Gray[]; thumb: Float32Array; spots: Spot[] } | null = null;
  private readonly steps: CameraStep[] = [];
  /** 估计不出的帧，最后用相邻帧补上 */
  private readonly unknown = new Set<number>();
  private readonly cuts: number[] = [];
  private usual = 4;
  private previous: Similarity | null = null;

  /** 画面与上一帧相同（可变帧率素材的重复帧） */
  repeat(): void { this.steps.push(still()); }
  push(gray: Gray): void {
    const index = this.steps.length, levels = pyramid(gray, 5), half = levels[1] ?? gray, k = gray.width / half.width;
    // 在半尺寸图上找角点，快四倍，精确位置由跟踪给出
    const spots = findSpots(half, { cols: COLS, rows: ROWS, perCell: 3, border: Math.round(half.width * 0.02), gap: 5 }).map((s) => ({ ...s, x: (s.x + 0.5) * k - 0.5, y: (s.y + 0.5) * k - 0.5 }));
    const now = { levels, thumb: thumbnail(gray), spots }, before = this.last;
    this.last = now;
    if (!before) { this.steps.push(still()); return; }
    const change = now.thumb.reduce((n, v, i) => n + Math.abs(v - before.thumb[i]!), 0) / now.thumb.length;
    const cx = (gray.width - 1) / 2, cy = (gray.height - 1) / 2, tolerance = Math.max(0.8, gray.width / 400);
    const attempt = (guess: Similarity | null) => {
      const pairs = followAll(before.levels, now.levels, before.spots, guess ? (x, y) => { const p = apply(guess, x - cx, y - cy); return { x: p.x + cx, y: p.y + cy }; } : undefined).map((p) => ({ ...p, x: p.x - cx, y: p.y - cy, u: p.u - cx, v: p.v - cy }));
      const cell = (p: { x: number; y: number }) => Math.floor(((p.y + cy) / gray.height) * ROWS) * COLS + Math.floor(((p.x + cx) / gray.width) * COLS);
      return { pairs, fit: fitMotion(pairs, { tolerance, cell }) };
    };
    let { pairs, fit } = attempt(null);
    // 甩镜头时位移超出搜索范围：用上一帧的运动作起点再试
    if ((!fit || fit.support < 0.4) && this.previous) { const again = attempt(this.previous); if ((again.fit?.support ?? 0) > (fit?.support ?? 0)) ({ pairs, fit } = again); }
    const trusted = fit !== null && fit.inliers.length >= 6 && fit.support >= 0.25 && pairs.length >= before.spots.length * 0.15;
    if (!trusted && change > 14 && change > this.usual * 2.5) { this.cuts.push(index); this.steps.push(still()); this.previous = null; return; }
    this.usual += (change - this.usual) * 0.1;
    this.previous = trusted ? fit!.motion : null;
    if (!trusted) { this.unknown.add(index); this.steps.push(still()); return; }
    const { motion } = fit!;
    this.steps.push({ x: motion.tx / gray.width, y: motion.ty / gray.height, rotation: angleOf(motion), scale: scaleOf(motion) });
  }
  /** cuts 为新画面的第一帧序号。大部分帧都估计不出时返回 null */
  finish(): { steps: CameraStep[]; cuts: number[] } | null {
    const { steps, unknown, cuts } = this;
    if (steps.length < 2 || unknown.size > (steps.length - 1 - cuts.length) * 0.5) return null;
    for (const i of unknown) {
      let a = i - 1, b = i + 1;
      while (unknown.has(a)) a--;
      while (unknown.has(b)) b++;
      const p = a > 0 && !cuts.includes(a) ? steps[a] : undefined, q = b < steps.length && !cuts.includes(b) ? steps[b] : undefined, l = p ?? q ?? still(), r = q ?? p ?? still(), t = (i - a) / (b - a), mix = (x: number, y: number) => x + (y - x) * t;
      steps[i] = { x: mix(l.x, r.x), y: mix(l.y, r.y), rotation: mix(l.rotation, r.rotation), scale: mix(l.scale, r.scale) };
    }
    return { steps, cuts };
  }
}
