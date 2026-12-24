import type { Canvas, Clip, Crop, Flip, VisualClip } from './schema/index.ts';
import { isPictureClip } from './schema/index.ts';

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
/** 画布像素坐标（原点左上）中的旋转矩形，rotation 为顺时针角度 */
export interface Box extends Size { cx: number; cy: number; rotation: number }

export const cropFraction = (crop: Crop): Size => ({
  width: Math.max(0.01, 1 - crop.left - crop.right), height: Math.max(0.01, 1 - crop.top - crop.bottom),
});

/**
 * 裁剪框内的画面旋转 angle 后，为不露出空角所需的最小放大倍数。
 * 围绕裁剪框中心旋转；已裁掉的边缘有余量时会先用余量，因此常为 1。
 */
export function cropZoom(crop: Crop, size: Size): number {
  if (!crop.angle) return 1;
  const f = cropFraction(crop), a = (crop.angle * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const w = f.width * size.width, h = f.height * size.height;
  const center = [(crop.left + f.width / 2) * size.width, (crop.top + f.height / 2) * size.height] as const;
  let zoom = 1;
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    // 框角在素材中的位置（反向旋转）；要求缩小到素材边界以内
    const x = (sx * w) / 2, y = (sy * h) / 2, u = x * c + y * s, v = -x * s + y * c;
    if (Math.abs(u) > 1e-6) zoom = Math.max(zoom, Math.abs(u) / Math.max(1, u > 0 ? size.width - center[0] : center[0]));
    if (Math.abs(v) > 1e-6) zoom = Math.max(zoom, Math.abs(v) / Math.max(1, v > 0 ? size.height - center[1] : center[1]));
  }
  return zoom;
}

/** 防抖对素材画面的修正：绕画面中心放大 scale、顺时针旋转 rotation 度，再平移 (x, y)（占画面宽、高的比例） */
export interface FrameShift { x: number; y: number; rotation: number; scale: number }

/**
 * 素材画面上的点（0..1，显示方向）→ 片段画面坐标（防抖、裁剪、裁剪旋转、翻转之后；中心 0，边缘 ±0.5）。
 * 与渲染取样互为逆变换，人脸关键点、跟踪目标都用它换算。size 为素材显示尺寸。
 */
export function sourceToPicture(p: Point, clip: { crop: Crop; flip: Flip }, size: Size, shift: FrameShift | null = null): Point {
  let x = (p.x - 0.5) * size.width, y = (p.y - 0.5) * size.height;
  if (shift) {
    const q = rotatePoint({ x, y }, shift.rotation);
    x = q.x * shift.scale + shift.x * size.width; y = q.y * shift.scale + shift.y * size.height;
  }
  const { crop, flip } = clip, f = cropFraction(crop), zoom = cropZoom(crop, size);
  const q = rotatePoint({ x: x - (crop.left + f.width / 2 - 0.5) * size.width, y: y - (crop.top + f.height / 2 - 0.5) * size.height }, crop.angle);
  return {
    x: ((q.x * zoom) / (f.width * size.width)) * (flip.horizontal ? -1 : 1),
    y: ((q.y * zoom) / (f.height * size.height)) * (flip.vertical ? -1 : 1),
  };
}

/** 上式的逆：片段画面上的位置（中心原点，边缘 ±0.5）→ 素材画面 0..1。在画布上框选目标时用 */
export function pictureToSource(p: Point, clip: { crop: Crop; flip: Flip }, size: Size, shift: FrameShift | null = null): Point {
  const { crop, flip } = clip, f = cropFraction(crop), zoom = cropZoom(crop, size);
  const q = rotatePoint({ x: (p.x * (flip.horizontal ? -1 : 1) * f.width * size.width) / zoom, y: (p.y * (flip.vertical ? -1 : 1) * f.height * size.height) / zoom }, -crop.angle);
  let x = q.x + (crop.left + f.width / 2 - 0.5) * size.width, y = q.y + (crop.top + f.height / 2 - 0.5) * size.height;
  if (shift) { const s = rotatePoint({ x: (x - shift.x * size.width) / shift.scale, y: (y - shift.y * size.height) / shift.scale }, -shift.rotation); x = s.x; y = s.y; }
  return { x: x / size.width + 0.5, y: y / size.height + 0.5 };
}

/**
 * 片段在画布上的外框，渲染与画布手柄共用。
 * content：画面类片段传素材显示尺寸（复合片段传画布尺寸）；文字、贴纸传 scale=1 时的像素尺寸。
 * clip 应为 evaluateClip 的结果。不含入场等动画造成的临时位移。
 */
export function clipBox(clip: VisualClip, canvas: Pick<Canvas, 'width' | 'height'>, content: Size): Box {
  let { width, height } = content;
  if (isPictureClip(clip)) {
    const f = cropFraction(clip.crop);
    width *= f.width; height *= f.height;
    const fit = Math.min(canvas.width / Math.max(1, width), canvas.height / Math.max(1, height));
    width *= fit; height *= fit;
  }
  const { x, y, scale, stretchX, stretchY, rotation } = clip.transform;
  return {
    cx: canvas.width * (0.5 + x), cy: canvas.height * (0.5 + y),
    width: width * scale * stretchX, height: height * scale * stretchY, rotation,
  };
}

export const rotatePoint = (p: Point, degrees: number): Point => {
  const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};
/** 左上、右上、右下、左下 */
export function boxCorners(box: Box): [Point, Point, Point, Point] {
  const corner = (sx: number, sy: number): Point => {
    const p = rotatePoint({ x: (sx * box.width) / 2, y: (sy * box.height) / 2 }, box.rotation);
    return { x: box.cx + p.x, y: box.cy + p.y };
  };
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}
/** 画布点 → 外框内坐标（中心为原点，未旋转，像素） */
export const toBoxSpace = (box: Box, p: Point): Point => rotatePoint({ x: p.x - box.cx, y: p.y - box.cy }, -box.rotation);
export function hitBox(box: Box, p: Point, padding = 0): boolean {
  const q = toBoxSpace(box, p);
  return Math.abs(q.x) <= box.width / 2 + padding && Math.abs(q.y) <= box.height / 2 + padding;
}
/** 轴对齐包围盒 */
export function boxBounds(box: Box): { left: number; top: number; right: number; bottom: number } {
  const xs = boxCorners(box).map((p) => p.x), ys = boxCorners(box).map((p) => p.y);
  return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
}

export const RATIO_VALUES: Record<string, number> = {
  '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4, '2.35:1': 2.35, '1.85:1': 1.85, '21:9': 21 / 9, '5.8inch': 1125 / 2436,
};
/** 给定宽高比与短边像素，得到偶数画布尺寸 */
export function canvasSizeForAspect(aspect: number, shortSide = 1080): Size {
  const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
  return aspect >= 1 ? { width: even(shortSide * aspect), height: even(shortSide) } : { width: even(shortSide), height: even(shortSide / aspect) };
}
export const isOnCanvas = (clip: Clip): clip is VisualClip => 'transform' in clip;
