import type { Canvas, Clip, Crop, VisualClip } from './schema/index.ts';
import { isPictureClip } from './schema/index.ts';

export interface Size { width: number; height: number }
export interface Point { x: number; y: number }
/** 画布像素坐标（原点左上）中的旋转矩形，rotation 为顺时针角度 */
export interface Box extends Size { cx: number; cy: number; rotation: number }

export const cropFraction = (crop: Crop): Size => ({
  width: Math.max(0.01, 1 - crop.left - crop.right), height: Math.max(0.01, 1 - crop.top - crop.bottom),
});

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

const rotate = (p: Point, degrees: number): Point => {
  const r = (degrees * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return { x: p.x * c - p.y * s, y: p.x * s + p.y * c };
};
/** 左上、右上、右下、左下 */
export function boxCorners(box: Box): [Point, Point, Point, Point] {
  const corner = (sx: number, sy: number): Point => {
    const p = rotate({ x: (sx * box.width) / 2, y: (sy * box.height) / 2 }, box.rotation);
    return { x: box.cx + p.x, y: box.cy + p.y };
  };
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}
/** 画布点 → 外框内坐标（中心为原点，未旋转，像素） */
export const toBoxSpace = (box: Box, p: Point): Point => rotate({ x: p.x - box.cx, y: p.y - box.cy }, -box.rotation);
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
