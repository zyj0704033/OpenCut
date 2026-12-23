import type { Mask } from '@opencut/core';
import type { Uniforms } from './device.ts';

/** 形状编号，与下方着色器一致。几何含义见 docs/contracts.md「蒙版几何」 */
export const MASKS: Record<string, number> = { mask_linear: 1, mask_mirror: 2, mask_circle: 3, mask_rectangle: 4, mask_heart: 5, mask_star: 6 };

/** maskAlpha(uv, size)：uv 为片段画面内坐标，size 为画面在输出中的像素尺寸 */
export const MASK_GLSL = `
uniform int uMask; uniform vec4 uMaskBox; uniform float uMaskAngle; uniform float uMaskFeather; uniform float uMaskRound; uniform float uMaskInvert;
float maskShape(vec2 p, vec2 box) {
  vec2 q = p / box;
  if (uMask == 3) return length(q) - 0.5;
  if (uMask == 5) return sdHeart(q);
  return sdStar(vec2(q.x * 0.951, q.y * 0.9045 - 0.0478), 0.5, 0.42);
}
float maskAlpha(vec2 uv, vec2 size) {
  if (uMask == 0) return 1.0;
  vec2 p = rot(-uMaskAngle) * ((uv - 0.5 - uMaskBox.xy) * size), box = max(uMaskBox.zw * size, vec2(1e-3));
  float d;
  if (uMask == 1) d = p.y;
  else if (uMask == 2) d = abs(p.y) - box.y * 0.5;
  else if (uMask == 4) { float r = uMaskRound * min(box.x, box.y) * 0.5; vec2 q = abs(p) - box * 0.5 + r; d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  else {
    // 除以梯度，把拉伸后的形状函数换算成像素距离，羽化宽度才均匀
    float e = 0.25; d = maskShape(p, box);
    vec2 g = vec2(maskShape(p + vec2(e, 0.0), box) - d, maskShape(p + vec2(0.0, e), box) - d) / e;
    d /= max(length(g), 1e-6);
  }
  float half_ = max(0.6, uMaskFeather * min(size.x, size.y) * 0.25), a = 1.0 - smoothstep(-half_, half_, d);
  return mix(a, 1.0 - a, uMaskInvert);
}`;

export function maskUniforms(mask: Mask | null): Uniforms {
  const kind = mask ? MASKS[mask.resourceId] ?? 0 : 0;
  if (!mask || !kind) return { uMask: 0 };
  return {
    uMask: kind, uMaskBox: [mask.x, mask.y, mask.width, mask.height], uMaskAngle: (mask.rotation * Math.PI) / 180,
    uMaskFeather: mask.feather, uMaskRound: mask.roundness, uMaskInvert: mask.invert ? 1 : 0,
  };
}
