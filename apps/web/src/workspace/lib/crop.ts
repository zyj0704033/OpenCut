import type { Crop, Point, Size } from '@opencut/core';

/**
 * 裁剪框几何。Frame 以画面中心为原点、单位为素材像素，且始终水平；画面绕自身中心顺时针转 angle。
 * 换回 Crop 时，裁剪矩形与 Frame 同心同尺寸。
 */
export interface Frame { x: number; y: number; width: number; height: number }

const rotate = (p: Point, degrees: number): Point => { const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r); return { x: p.x * c - p.y * s, y: p.x * s + p.y * c }; };
const MIN = 16;

export function frameFromCrop(crop: Crop, source: Size): Frame {
  const width = (1 - crop.left - crop.right) * source.width, height = (1 - crop.top - crop.bottom) * source.height;
  const center = rotate({ x: (crop.left + (1 - crop.left - crop.right) / 2 - 0.5) * source.width, y: (crop.top + (1 - crop.top - crop.bottom) / 2 - 0.5) * source.height }, crop.angle);
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}
export function cropFromFrame(frame: Frame, angle: number, source: Size): Crop {
  const c = rotate({ x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }, -angle);
  const w = frame.width / source.width, h = frame.height / source.height;
  const cx = c.x / source.width + 0.5, cy = c.y / source.height + 0.5;
  const fix = (n: number) => { const v = Math.min(0.98, Math.max(0, Math.round(n * 1e5) / 1e5)); return v < 0.0005 ? 0 : v; };
  return { left: fix(cx - w / 2), right: fix(1 - cx - w / 2), top: fix(cy - h / 2), bottom: fix(1 - cy - h / 2), angle };
}
/** 四角是否都在画面内，保证裁剪后没有空白 */
export function isInside(frame: Frame, angle: number, source: Size): boolean {
  return [[0, 0], [1, 0], [1, 1], [0, 1]].every(([i, j]) => {
    const p = rotate({ x: frame.x + i! * frame.width, y: frame.y + j! * frame.height }, -angle);
    return Math.abs(p.x) <= source.width / 2 + 0.5 && Math.abs(p.y) <= source.height / 2 + 0.5;
  });
}
/** 给定角度下，同心同比例能放进画面的框；位置会尽量少移动 */
export function fitFrame(frame: Frame, angle: number, source: Size): Frame {
  const r = (angle * Math.PI) / 180, cos = Math.abs(Math.cos(r)), sin = Math.abs(Math.sin(r));
  const extent = (w: number, h: number) => ({ x: (w * cos + h * sin) / 2, y: (w * sin + h * cos) / 2 });
  let e = extent(frame.width, frame.height);
  const k = Math.min(1, source.width / 2 / e.x, source.height / 2 / e.y);
  const width = frame.width * k, height = frame.height * k;
  e = extent(width, height);
  const c = rotate({ x: frame.x + frame.width / 2, y: frame.y + frame.height / 2 }, -angle);
  const clamp = (v: number, limit: number) => Math.min(Math.max(0, limit), Math.max(-Math.max(0, limit), v));
  const center = rotate({ x: clamp(c.x, source.width / 2 - e.x), y: clamp(c.y, source.height / 2 - e.y) }, angle);
  return { x: center.x - width / 2, y: center.y - height / 2, width, height };
}
/** 从 from 向 to 移动，越界时停在边界上 */
function limit(from: Frame, to: Frame, angle: number, source: Size): Frame {
  if (isInside(to, angle, source)) return to;
  const at = (t: number): Frame => ({ x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, width: from.width + (to.width - from.width) * t, height: from.height + (to.height - from.height) * t });
  let lo = 0, hi = 1;
  for (let i = 0; i < 20; i++) { const mid = (lo + hi) / 2; if (isInside(at(mid), angle, source)) lo = mid; else hi = mid; }
  return at(lo);
}
export function moveFrame(frame: Frame, dx: number, dy: number, angle: number, source: Size): Frame {
  // 两个方向分别限制，沿边滑动更顺手
  const a = limit(frame, { ...frame, x: frame.x + dx }, angle, source);
  return limit(a, { ...a, y: a.y + dy }, angle, source);
}
/** 拖动手柄：hx、hy 取 -1/0/1 表示左(上)/不变/右(下)。对边固定；给定 aspect 时保持比例。 */
export function resizeFrame(frame: Frame, hx: -1 | 0 | 1, hy: -1 | 0 | 1, dx: number, dy: number, aspect: number | null, angle: number, source: Size): Frame {
  let width = Math.max(MIN, frame.width + hx * dx), height = Math.max(MIN, frame.height + hy * dy);
  if (aspect) {
    if (hx && hy) { if (width / height > aspect) height = width / aspect; else width = height * aspect; }
    else if (hx) height = width / aspect; else width = height * aspect;
  }
  const x = hx < 0 ? frame.x + frame.width - width : hx > 0 ? frame.x : frame.x + (frame.width - width) / 2;
  const y = hy < 0 ? frame.y + frame.height - height : hy > 0 ? frame.y : frame.y + (frame.height - height) / 2;
  const next = limit(frame, { x, y, width, height }, angle, source);
  if (!aspect && hx && hy) {
    // 自由比例的角：一个方向到边后另一个方向仍可继续
    const alongX = resizeFrame(next, hx, 0, hx * (width - next.width), 0, null, angle, source);
    return resizeFrame(alongX, 0, hy, 0, hy * (height - alongX.height), null, angle, source);
  }
  return next;
}
/** 以当前框为中心，取画面内最大的指定比例框 */
export function frameForAspect(frame: Frame, aspect: number, angle: number, source: Size): Frame {
  const cx = frame.x + frame.width / 2, cy = frame.y + frame.height / 2, big = Math.max(source.width, source.height) * 2;
  const width = aspect >= 1 ? big : big * aspect, height = width / aspect;
  return fitFrame({ x: cx - width / 2, y: cy - height / 2, width, height }, angle, source);
}
