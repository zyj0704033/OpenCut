import { cropFraction, type Box, type Crop, type Size } from '@opencut/core';
import type { Motion } from './animations.ts';

type Vec3 = [number, number, number];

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

/**
 * 输出 uv（裁剪、旋转、翻转后的画面，左上为原点）→ 纹理 uv 的仿射变换，列主序 3x3。
 * size 为素材显示尺寸；orientation 为把纹理顺时针转多少度才是正向。
 */
export function sourceMatrix(size: Size, crop: Crop | null, flip: { horizontal: boolean; vertical: boolean } | null, orientation: number): number[] {
  const f = crop ? cropFraction(crop) : { width: 1, height: 1 };
  const k = crop ? cropZoom(crop, size) : 1, a = ((crop?.angle ?? 0) * Math.PI) / 180, c = Math.cos(a) / k, s = Math.sin(a) / k;
  const cx = (crop?.left ?? 0) + f.width / 2, cy = (crop?.top ?? 0) + f.height / 2;
  const at = (u: number, v: number): [number, number] => {
    const x = (flip?.horizontal ? 0.5 - u : u - 0.5) * f.width * size.width, y = (flip?.vertical ? 0.5 - v : v - 0.5) * f.height * size.height;
    const p = cx + (x * c + y * s) / size.width, q = cy + (-x * s + y * c) / size.height;
    return orientation === 90 ? [q, 1 - p] : orientation === 180 ? [1 - p, 1 - q] : orientation === 270 ? [1 - q, p] : [p, q];
  };
  const o = at(0, 0), x = at(1, 0), y = at(0, 1);
  return [x[0] - o[0], x[1] - o[1], 0, y[0] - o[0], y[1] - o[1], 0, o[0], o[1], 1];
}

/**
 * 片段画面 uv → 裁剪空间的齐次坐标（含动画的位移、缩放、斜切与三维翻转），列主序 3x3。
 * 帧缓冲自上而下存放，因此 y 不取反。
 */
export function layerMatrix(box: Box, motion: Motion, canvas: Size): number[] {
  const r = (box.rotation * Math.PI) / 180, reach = { x: Math.abs(box.width * Math.cos(r)) + Math.abs(box.height * Math.sin(r)), y: Math.abs(box.width * Math.sin(r)) + Math.abs(box.height * Math.cos(r)) };
  const px = motion.pivotX * box.width, py = motion.pivotY * box.height;
  const rx = (motion.rotationX * Math.PI) / 180, ry = (motion.rotationY * Math.PI) / 180, rz = (motion.rotation * Math.PI) / 180, skew = Math.tan((motion.skew * Math.PI) / 180);
  const distance = 1.6 * Math.max(canvas.width, canvas.height);
  const cx = box.cx + motion.x * reach.x, cy = box.cy + motion.y * reach.y;
  const at = (u: number, v: number): Vec3 => {
    let x = ((u - 0.5) * box.width - px) * motion.scaleX, y = ((v - 0.5) * box.height - py) * motion.scaleY, z = 0;
    x += y * skew;
    [x, z] = [x * Math.cos(ry), -x * Math.sin(ry)];
    [y, z] = [y * Math.cos(rx) - z * Math.sin(rx), y * Math.sin(rx) + z * Math.cos(rx)];
    const w = 1 + z / distance;
    [x, y] = [x * Math.cos(rz) - y * Math.sin(rz) + px * w, x * Math.sin(rz) + y * Math.cos(rz) + py * w];
    [x, y] = [x * Math.cos(r) - y * Math.sin(r), x * Math.sin(r) + y * Math.cos(r)];
    return [((x + cx * w) / canvas.width) * 2 - w, ((y + cy * w) / canvas.height) * 2 - w, w];
  };
  // 每一项对 (u,v) 都是仿射的，三个点即可确定整个矩阵
  const o = at(0, 0), x = at(1, 0), y = at(0, 1);
  return [x[0] - o[0], x[1] - o[1], x[2] - o[2], y[0] - o[0], y[1] - o[1], y[2] - o[2], ...o];
}
