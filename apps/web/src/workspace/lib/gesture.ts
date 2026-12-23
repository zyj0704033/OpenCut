import { snapRotation, toBoxSpace, type Box, type Guide, type Mask, type Point, type Size } from '@opencut/core';

/** 画布手柄的几何计算。全部为纯函数，坐标为画布像素（原点左上）。 */

export type Side = 'left' | 'right' | 'top' | 'bottom';
const length = (p: Point) => Math.hypot(p.x, p.y);
const minus = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
/** 写入草稿的小数统一保留五位，避免浮点尾数 */
export const tidy = (v: number): number => Math.round(v * 1e5) / 1e5 || 0;
export const tidyAll = <T,>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? (tidy(v) as T) : v]));
export const normalizeDegrees = (d: number): number => { const n = ((d % 360) + 540) % 360 - 180; return Object.is(n, -0) ? 0 : Math.round(n * 100) / 100; };

/** 以中心为基准等比缩放：返回相对拖动开始的倍数。未倾斜时边缘可吸附画布边。 */
export function scaleFactor(box: Box, from: Point, to: Point, canvas: Size, threshold: number): { factor: number; guides: Guide[] } {
  const center = { x: box.cx, y: box.cy }, a = minus(from, center), b = minus(to, center);
  let factor = Math.max(0.02, (a.x * b.x + a.y * b.y) / Math.max(1, length(a) ** 2));
  const guides: Guide[] = [];
  const turns = box.rotation / 90;
  if (threshold > 0 && Math.abs(turns - Math.round(turns)) < 1e-6) {
    const swapped = Math.round(turns) % 2 !== 0;
    const halfW = (swapped ? box.height : box.width) / 2, halfH = (swapped ? box.width : box.height) / 2;
    let best = threshold;
    const candidates: { half: number; axis: 'x' | 'y'; at: number; center: number }[] = [
      { half: halfW, axis: 'x', at: 0, center: box.cx }, { half: halfW, axis: 'x', at: canvas.width, center: box.cx },
      { half: halfH, axis: 'y', at: 0, center: box.cy }, { half: halfH, axis: 'y', at: canvas.height, center: box.cy },
    ];
    const free = factor;
    for (const c of candidates) {
      const target = Math.abs(c.at - c.center), distance = Math.abs(c.half * free - target);
      if (target < 1 || c.half < 1 || distance > best) continue;
      // 同时贴住两边（居中铺满）时两条线都显示
      if (distance < best - 0.01) guides.length = 0;
      best = distance; factor = target / c.half; guides.push({ axis: c.axis, at: c.at });
    }
  }
  return { factor, guides };
}

/** 拖动某条边：以中心为基准改变该方向尺寸，返回倍数 */
export function sideFactor(box: Box, side: Side, from: Point, to: Point): number {
  const a = toBoxSpace(box, from), b = toBoxSpace(box, to), horizontal = side === 'left' || side === 'right';
  const start = horizontal ? a.x : a.y;
  return Math.max(0.02, (horizontal ? b.x : b.y) / (Math.abs(start) < 1 ? Math.sign(start || 1) : start));
}

/** 旋转手柄：返回新角度，跨越 ±180° 时连续；step 为 true（按住 Shift）时按 15° 步进 */
export function rotateTo(startRotation: number, center: Point, from: Point, to: Point, step: boolean): number {
  const angle = (p: Point) => (Math.atan2(p.y - center.y, p.x - center.x) * 180) / Math.PI;
  const next = startRotation + normalizeDegrees(angle(to) - angle(from));
  return step ? Math.round(next / 15) * 15 : Math.round(snapRotation(next) * 10) / 10;
}

// ---------- 蒙版 ----------

/** 片段画面空间：以画面中心为原点的未旋转像素，尺寸为拉伸前的画面；拉伸由外框体现 */
export interface MaskFrame { box: Box; width: number; height: number }
const rotate = (p: Point, degrees: number): Point => { const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return { x: p.x * c - p.y * s, y: p.x * s + p.y * c }; };

/** 蒙版局部坐标（像素，已按蒙版旋转） → 画布 */
export function maskToCanvas(frame: MaskFrame, mask: Pick<Mask, 'x' | 'y' | 'rotation'>, local: Point): Point {
  const q = rotate(local, mask.rotation);
  const p = { x: (q.x + mask.x * frame.width) * (frame.box.width / frame.width), y: (q.y + mask.y * frame.height) * (frame.box.height / frame.height) };
  const r = rotate(p, frame.box.rotation);
  return { x: r.x + frame.box.cx, y: r.y + frame.box.cy };
}
/** 画布 → 蒙版局部坐标 */
export function canvasToMask(frame: MaskFrame, mask: Pick<Mask, 'x' | 'y' | 'rotation'>, point: Point): Point {
  const q = canvasToPicture(frame, point);
  return rotate({ x: q.x - mask.x * frame.width, y: q.y - mask.y * frame.height }, -mask.rotation);
}
/** 画布 → 片段画面像素（中心原点） */
export function canvasToPicture(frame: MaskFrame, point: Point): Point {
  const p = toBoxSpace(frame.box, point);
  return { x: (p.x * frame.width) / Math.max(1e-6, frame.box.width), y: (p.y * frame.height) / Math.max(1e-6, frame.box.height) };
}

// ---------- 对齐 ----------

export type Align = 'left' | 'centerX' | 'right' | 'top' | 'centerY' | 'bottom';
/** 对齐到画布某边或中线所需的位移（画布像素） */
export function alignDelta(bounds: { left: number; top: number; right: number; bottom: number }, canvas: Size, align: Align): Point {
  switch (align) {
    case 'left': return { x: -bounds.left, y: 0 };
    case 'right': return { x: canvas.width - bounds.right, y: 0 };
    case 'centerX': return { x: (canvas.width - bounds.left - bounds.right) / 2, y: 0 };
    case 'top': return { x: 0, y: -bounds.top };
    case 'bottom': return { x: 0, y: canvas.height - bounds.bottom };
    case 'centerY': return { x: 0, y: (canvas.height - bounds.top - bounds.bottom) / 2 };
  }
}
/** 铺满画布所需的缩放倍数（相对当前外框，旋转已计入） */
export function coverFactor(box: Box, canvas: Size): number {
  const r = (box.rotation * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  return Math.max((canvas.width * c + canvas.height * s) / box.width, (canvas.width * s + canvas.height * c) / box.height);
}
