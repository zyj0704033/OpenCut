import { clamp } from './math.ts';

/** 画布像素坐标，左上角为原点 */
export interface Rect { x: number; y: number; w: number; h: number }
export interface Point { x: number; y: number }

/** 归一化位置（中心为 0、边缘 ±0.5，与草稿的 transform 相同）→ 像素 */
export const toPixels = (p: Point, stage: { w: number; h: number }): Point => ({ x: (p.x + 0.5) * stage.w, y: (p.y + 0.5) * stage.h });
export const overlap = (a: Rect, b: Rect) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

export type Side = 'right' | 'left' | 'top' | 'bottom';
/**
 * 给一块内容找位置：放在 around 的某一侧，留在 within 之内，尽量不压到 avoid（人脸、字幕、已有文字）。
 * 目标在动时，用整段轨迹的外框调用一次，位置才不会中途跳变。
 */
export function place(size: { w: number; h: number }, { around, avoid = [], within, gap = 0, prefer = ['right', 'left', 'top', 'bottom'] }: { around: Rect; avoid?: readonly Rect[]; within: Rect; gap?: number; prefer?: readonly Side[] }): Rect & { side: Side } {
  const cx = around.x + around.w / 2 - size.w / 2, cy = around.y + around.h / 2 - size.h / 2;
  const raw: Record<Side, Point> = { right: { x: around.x + around.w + gap, y: cy }, left: { x: around.x - gap - size.w, y: cy }, top: { x: cx, y: around.y - gap - size.h }, bottom: { x: cx, y: around.y + around.h + gap } };
  let best: (Rect & { side: Side }) | null = null, least = Infinity;
  prefer.forEach((side, i) => {
    const x = clamp(raw[side].x, within.x, Math.max(within.x, within.x + within.w - size.w)), y = clamp(raw[side].y, within.y, Math.max(within.y, within.y + within.h - size.h));
    const box = { x, y, ...size, side }, cost = overlap(box, around) * 2 + avoid.reduce((n, a) => n + overlap(box, a), 0) + i * size.w * size.h * 0.01;
    if (cost < least) { least = cost; best = box; }
  });
  return best!;
}
/** 一组点的外框 */
export function bounds(points: readonly Point[], pad = 0): Rect {
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y), x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
  return { x, y, w: Math.max(...xs) + pad - x, h: Math.max(...ys) + pad - y };
}
