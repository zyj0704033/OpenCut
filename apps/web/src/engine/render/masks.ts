import { MAX_MASKS, activeMasks, type Mask, type MaskMode } from '@opencut/core';
import type { Uniforms } from './device.ts';

/** 形状编号，与下方着色器一致。几何含义见 docs/contracts.md「蒙版几何」 */
export const MASKS: Record<string, number> = { mask_linear: 1, mask_mirror: 2, mask_circle: 3, mask_rectangle: 4, mask_heart: 5, mask_star: 6 };

const MODES: Record<MaskMode, number> = { add: 0, subtract: 1, intersect: 2, exclude: 3 };

/** maskAlpha(uv, size)：uv 为片段画面内坐标，size 为画面在输出中的像素尺寸。逐个求覆盖率后按 core 的 combineMasks 合并 */
export const MASK_GLSL = `
uniform float uMaskCount; uniform vec4 uMaskBox[${MAX_MASKS}]; uniform vec4 uMaskForm[${MAX_MASKS}]; uniform vec4 uMaskMix[${MAX_MASKS}];
float maskShape(int kind, vec2 p, vec2 box) {
  vec2 q = p / box;
  if (kind == 3) return length(q) - 0.5;
  if (kind == 5) return sdHeart(q);
  return sdStar(vec2(q.x * 0.951, q.y * 0.9045 - 0.0478), 0.5, 0.42);
}
float maskOne(int i, vec2 uv, vec2 size) {
  vec4 at = uMaskBox[i], form = uMaskForm[i]; int kind = int(form.x + 0.5);
  vec2 p = rot(-form.y) * ((uv - 0.5 - at.xy) * size), box = max(at.zw * size, vec2(1e-3));
  float d;
  if (kind == 1) d = p.y;
  else if (kind == 2) d = abs(p.y) - box.y * 0.5;
  else if (kind == 4) { float r = form.w * min(box.x, box.y) * 0.5; vec2 q = abs(p) - box * 0.5 + r; d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
  else {
    // 除以梯度，把拉伸后的形状函数换算成像素距离，羽化宽度才均匀
    float e = 0.25; d = maskShape(kind, p, box);
    vec2 g = vec2(maskShape(kind, p + vec2(e, 0.0), box) - d, maskShape(kind, p + vec2(0.0, e), box) - d) / e;
    d /= max(length(g), 1e-6);
  }
  float half_ = max(0.6, form.z * min(size.x, size.y) * 0.25), a = 1.0 - smoothstep(-half_, half_, d);
  return mix(a, 1.0 - a, uMaskMix[i].x);
}
float maskAlpha(vec2 uv, vec2 size) {
  // 第一个为相减、相交时从整幅画面开始
  float below = uMaskMix[0].z == 1.0 || uMaskMix[0].z == 2.0 ? 1.0 : 0.0; int count = int(uMaskCount + 0.5);
  for (int i = 0; i < count; i++) {
    float own = maskOne(i, uv, size), k = uMaskMix[i].y; int mode = int(uMaskMix[i].z + 0.5);
    if (mode == 2) { below *= 1.0 - k * (1.0 - own); continue; }
    own *= k;
    below = mode == 0 ? below + own - below * own : mode == 1 ? below * (1.0 - own) : below + own - 2.0 * below * own;
  }
  return below;
}`;

/** 引擎认识的、参与合并的蒙版；没有则不需要蒙版着色器 */
export const drawnMasks = (masks: readonly Mask[]): Mask[] => activeMasks(masks).filter((m) => m.resourceId in MASKS).slice(0, MAX_MASKS);
export function maskUniforms(masks: readonly Mask[]): Uniforms {
  const n = masks.length * 4, box = new Float32Array(n), form = new Float32Array(n), mix = new Float32Array(n);
  masks.forEach((m, i) => {
    box.set([m.x, m.y, m.width, m.height], i * 4);
    form.set([MASKS[m.resourceId]!, (m.rotation * Math.PI) / 180, m.feather, m.roundness], i * 4);
    mix.set([m.invert ? 1 : 0, m.opacity, MODES[m.mode], 0], i * 4);
  });
  return { uMaskCount: masks.length, uMaskBox: box, uMaskForm: form, uMaskMix: mix };
}
