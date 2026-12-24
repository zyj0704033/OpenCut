import { grab, type Gray } from './image.ts';

export interface Spot { x: number; y: number; strength: number }
/** 在每个网格内挑最容易跟踪的角点（Shi-Tomasi），分布均匀，不会全挤在纹理最密处。在给定图上找，坐标属于该图 */
export function findSpots(img: Gray, options: { cols: number; rows: number; perCell: number; border: number; /** 两点最小间距 */ gap: number; accept?: (x: number, y: number) => boolean }): Spot[] {
  const { width: w, height: h, data: d } = img, { cols, rows, perCell, border, gap } = options, r = 2, side = 2 * r + 1, n = side * side;
  // 先逐列累加最近 side 行，再横向滑动求窗口和
  const xx = new Float64Array(w), xy = new Float64Array(w), yy = new Float64Array(w), rowsXX = new Float32Array(w * side), rowsXY = new Float32Array(w * side), rowsYY = new Float32Array(w * side);
  const edge = Math.max(border, r + 1), cells: Spot[][] = Array.from({ length: cols * rows }, () => []);
  for (let y = 1; y < h - 1; y++) {
    const slot = (y % side) * w, row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const gx = (d[row + x + 1]! - d[row + x - 1]!) * 0.5, gy = (d[row + w + x]! - d[row - w + x]!) * 0.5, i = slot + x, a = gx * gx, b = gx * gy, c = gy * gy;
      xx[x]! += a - rowsXX[i]!; xy[x]! += b - rowsXY[i]!; yy[x]! += c - rowsYY[i]!;
      rowsXX[i] = a; rowsXY[i] = b; rowsYY[i] = c;
    }
    const cy = y - r;
    if (cy < edge || cy >= h - edge) continue;
    let a = 0, b = 0, c = 0;
    for (let x = edge - r; x <= edge + r; x++) { a += xx[x]!; b += xy[x]!; c += yy[x]!; }
    for (let x = edge; x < w - edge; a += xx[x + r + 1]! - xx[x - r]!, b += xy[x + r + 1]! - xy[x - r]!, c += yy[x + r + 1]! - yy[x - r]!, x++) {
      const half = (a - c) / 2, strength = ((a + c) / 2 - Math.sqrt(half * half + b * b)) / n;
      if (strength < 4) continue;
      const cell = cells[Math.min(rows - 1, Math.floor((cy / h) * rows)) * cols + Math.min(cols - 1, Math.floor((x / w) * cols))]!;
      let weak = -1, near = -1;
      for (let i = 0; i < cell.length; i++) { const s = cell[i]!; if (Math.abs(s.x - x) < gap && Math.abs(s.y - cy) < gap) near = i; if (weak < 0 || s.strength < cell[weak]!.strength) weak = i; }
      const at = near >= 0 ? near : cell.length < perCell ? cell.length : weak;
      if (at < cell.length && cell[at]!.strength >= strength) continue;
      if (options.accept && !options.accept(x, cy)) continue;
      cell[at] = { x, y: cy, strength };
    }
  }
  const all = cells.flat(), best = all.reduce((m, s) => Math.max(m, s.strength), 0);
  return all.filter((s) => s.strength > best * 0.002);
}

const RADIUS = 5, SIDE = RADIUS * 2 + 1, COUNT = SIDE * SIDE, WIDE = SIDE + 2;
const around = new Float32Array(WIDE * WIDE), patch = new Float32Array(COUNT), gradX = new Float32Array(COUNT), gradY = new Float32Array(COUNT), now = new Float32Array(COUNT);
/**
 * 金字塔 Lucas-Kanade：求 from 中一点在 to 中的位置，start 为初始猜测。亮度整体变化不影响结果。
 * 跟不上时返回 null；residual 为窗口内的平均误差（灰度）。
 */
export function follow(from: readonly Gray[], to: readonly Gray[], x: number, y: number, start: { x: number; y: number } = { x, y }): { x: number; y: number; residual: number } | null {
  const top = Math.min(from.length, to.length) - 1;
  let scale = 1 / 2 ** top, dx = (start.x - x) * scale, dy = (start.y - y) * scale, residual = 0;
  for (let level = top; level >= 0; level--, scale *= 2) {
    const a = from[level]!, b = to[level]!, px = (x + 0.5) * scale - 0.5, py = (y + 0.5) * scale - 0.5;
    let xx = 0, xy = 0, yy = 0, mean = 0;
    grab(a, px - RADIUS - 1, py - RADIUS - 1, WIDE, around);
    for (let j = 0, i = 0; j < SIDE; j++) for (let k = 0, q = (j + 1) * WIDE + 1; k < SIDE; k++, i++, q++) {
      const gx = (around[q + 1]! - around[q - 1]!) * 0.5, gy = (around[q + WIDE]! - around[q - WIDE]!) * 0.5, v = around[q]!;
      patch[i] = v; gradX[i] = gx; gradY[i] = gy; mean += v;
      xx += gx * gx; xy += gx * gy; yy += gy * gy;
    }
    mean /= COUNT;
    const det = xx * yy - xy * xy, weakest = (xx + yy) / 2 - Math.sqrt(((xx - yy) / 2) ** 2 + xy * xy);
    if (weakest / COUNT < 0.8 || det < 1e-6) { if (level === 0) return null; dx *= 2; dy *= 2; continue; }
    for (let step = 0; step < 10; step++) {
      let average = 0, ex = 0, ey = 0;
      grab(b, px + dx - RADIUS, py + dy - RADIUS, SIDE, now);
      for (let i = 0; i < COUNT; i++) average += now[i]!;
      average /= COUNT; residual = 0;
      for (let i = 0; i < COUNT; i++) { const e = patch[i]! - mean - (now[i]! - average); ex += e * gradX[i]!; ey += e * gradY[i]!; residual += Math.abs(e); }
      const mx = (yy * ex - xy * ey) / det, my = (xx * ey - xy * ex) / det;
      dx += mx; dy += my;
      if (mx * mx + my * my < (level ? 4e-3 : 2e-5)) break;
    }
    if (level > 0) { dx *= 2; dy *= 2; }
    if (!Number.isFinite(dx + dy) || Math.abs(dx) > b.width || Math.abs(dy) > b.height) return null;
  }
  const nx = x + dx, ny = y + dy, end = to[0]!;
  if (nx < 0 || ny < 0 || nx > end.width - 1 || ny > end.height - 1) return null;
  return { x: nx, y: ny, residual: residual / COUNT };
}

export interface Pair { x: number; y: number; u: number; v: number; residual: number }
/** 跟踪一组点，并倒着跟回来核对；回不到原处的不可信，丢弃 */
export function followAll(from: readonly Gray[], to: readonly Gray[], spots: readonly { x: number; y: number }[], guess?: (x: number, y: number) => { x: number; y: number }, tolerance = 0.6): Pair[] {
  // 倒着核对时已知大致位置，只需最细的两层
  const out: Pair[] = [], near = from.slice(0, 2), far = to.slice(0, 2);
  for (const s of spots) {
    const there = follow(from, to, s.x, s.y, guess?.(s.x, s.y));
    if (!there || there.residual > 24) continue;
    const back = follow(far, near, there.x, there.y, s);
    if (back && Math.hypot(back.x - s.x, back.y - s.y) < tolerance) out.push({ x: s.x, y: s.y, u: there.x, v: there.y, residual: there.residual });
  }
  return out;
}
