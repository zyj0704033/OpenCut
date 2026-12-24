import { BLEND_MODES, type BlendMode } from '@opencut/core';
import { COMMON, HEAD } from './glsl.ts';
import { MASK_GLSL } from './masks.ts';

/** 图层四边形。向外扩展一圈，边缘在片元中按覆盖率抗锯齿 */
export const LAYER_VERTEX = `#version 300 es
uniform mat3 uMatrix; uniform vec2 uMargin; uniform float uFlip; out vec2 vUv;
void main() { vec2 p = vec2(gl_VertexID & 1, gl_VertexID >> 1); vUv = mix(-uMargin, 1.0 + uMargin, p); vec3 q = uMatrix * vec3(vUv, 1.0); gl_Position = vec4(q.x, q.y * uFlip, 0.0, q.z); }`;

/** 按缩小倍数自动增加采样点，大图缩小显示时不闪烁 */
export const SAMPLE_GLSL = `
vec4 sampleArea(sampler2D t, vec2 uv, vec2 dx, vec2 dy) {
  vec2 s = vec2(textureSize(t, 0));
  vec2 n = clamp(ceil(vec2(length(dx * s), length(dy * s)) * 0.5 - 0.05), 1.0, 6.0);
  if (n.x * n.y < 1.5) return texture(t, uv);
  vec4 sum = vec4(0.0);
  for (float i = 0.0; i < n.x; i++) for (float j = 0.0; j < n.y; j++) sum += texture(t, uv + dx * ((i + 0.5) / n.x - 0.5) + dy * ((j + 0.5) / n.y - 0.5));
  return sum / (n.x * n.y);
}`;

/** masked 为带蒙版，moving 为正在播放带揭示、闪白或色散的动画；都没有时是最省的版本 */
export const layerShader = (masked: boolean, moving: boolean) => (): string => `${HEAD}${masked || moving ? COMMON : ''}${masked ? MASK_GLSL : ''}${SAMPLE_GLSL}
uniform sampler2D uTex; uniform mat3 uSource; uniform vec2 uSize; uniform float uOpacity;
${moving ? MOVING_GLSL : ''}
void main() {
  vec2 fw = max(fwidth(vUv), 1e-6), edge = clamp(min(vUv, 1.0 - vUv) / fw + 0.5, 0.0, 1.0);
  float cover = edge.x * edge.y;
  if (cover <= 0.0) { outColor = vec4(0.0); return; }
  vec2 uv = (uSource * vec3(clamp(vUv, 0.0, 1.0), 1.0)).xy;
  vec2 dx = (uSource * vec3(dFdx(vUv), 0.0)).xy, dy = (uSource * vec3(dFdy(vUv), 0.0)).xy;
  vec4 c = sampleArea(uTex, uv, dx, dy);
${moving ? `
  if (uSplit != 0.0) {
    vec2 s = (uSource * vec3(uSplit, 0.0, 0.0)).xy;
    vec4 r = sampleArea(uTex, uv + s, dx, dy), b = sampleArea(uTex, uv - s, dx, dy);
    c = vec4(r.r, c.g, b.b, max(c.a, max(r.a, b.a)));
  }
  c.rgb = uFlash >= 0.0 ? mix(c.rgb, vec3(c.a), uFlash) : c.rgb * (1.0 + uFlash);` : ''}
  outColor = c * (cover * uOpacity${masked ? ' * maskAlpha(vUv, uSize)' : ''}${moving ? ' * reveal(vUv)' : ''});
}`;
/** 揭示方式编号，见 animations.ts */
const MOVING_GLSL = `uniform float uFlash; uniform float uSplit; uniform int uReveal; uniform float uRevealAmount; uniform float uRevealAngle;
float reveal(vec2 uv) {
  float t = uRevealAmount, soft = 0.06; vec2 p = uv - 0.5, asp = uSize / min(uSize.x, uSize.y);
  vec2 d = vec2(cos(uRevealAngle), sin(uRevealAngle));
  if (uReveal == 0) return 1.0;
  if (uReveal == 1) { float x = dot(p, d) / (abs(d.x) + abs(d.y)) + 0.5; return 1.0 - smoothstep(t * (1.0 + soft) - soft, t * (1.0 + soft), x); }
  if (uReveal == 2) return 1.0 - smoothstep(-0.01, 0.01, length(p * asp) - t * length(asp) * 0.51);
  if (uReveal == 3) return 1.0 - smoothstep(-0.006, 0.006, abs(dot(p, d)) - t * 0.51);
  if (uReveal == 4) return 1.0 - smoothstep(-0.02, 0.02, fract(dot(uv, d) * 8.0) - t * 1.04);
  if (uReveal == 5) { float a = atan(p.x * asp.x, -p.y * asp.y) / TAU; return 1.0 - smoothstep(-0.004, 0.004, fract(a + 1.0) - t * 1.01); }
  if (uReveal == 6) { vec2 g = floor(uv * asp * 14.0); return step(hash(g + 3.0) + 1e-3, t); }
  return 1.0 - smoothstep(t * 1.2 - 0.2, t * 1.2, fbm(uv * asp * 5.0 + 9.0));
}`;

const modes: Record<BlendMode, string> = {
  normal: 's', darken: 'min(b, s)', multiply: 'b * s',
  colorBurn: 'vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b))',
  lighten: 'max(b, s)', screen: 'b + s - b * s',
  colorDodge: 'vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b))',
  add: 'min(b + s, 1.0)', overlay: 'hard(s, b)',
  softLight: 'mix(b - (1.0 - 2.0 * s) * b * (1.0 - b), b + (2.0 * s - 1.0) * (mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, step(b, vec3(0.25))) - b), step(vec3(0.5), s))',
  hardLight: 'hard(b, s)', difference: 'abs(b - s)', exclusion: 'b + s - 2.0 * b * s',
  hue: 'setLum(setSat(s, sat(b)), lum(b))', saturation: 'setLum(setSat(b, sat(s)), lum(b))', color: 'setLum(s, lum(b))', luminosity: 'setLum(b, lum(s))',
};
/** 图层与底图混合，公式按 W3C Compositing（与常见图像软件一致），正确处理两侧透明度 */
export const blendShader = (mode: BlendMode) => (): string => `${HEAD}
uniform sampler2D uBase; uniform sampler2D uTex; uniform float uAmount;
float burn(float b, float s) { return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s); }
float dodge(float b, float s) { return b <= 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s)); }
vec3 hard(vec3 b, vec3 s) { return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(vec3(0.5), s)); }
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
float sat(vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setLum(vec3 c, float l) {
  c += l - lum(c); float n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-5);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-5);
  return c;
}
vec3 setSat(vec3 c, float s) { float n = min(c.r, min(c.g, c.b)), x = max(c.r, max(c.g, c.b)); return x > n ? (c - n) * s / (x - n) : vec3(0.0); }
void main() {
  vec4 B = texture(uBase, vUv), S = texture(uTex, vUv) * uAmount;
  vec3 b = B.a > 0.0 ? B.rgb / B.a : vec3(0.0), s = S.a > 0.0 ? S.rgb / S.a : vec3(0.0);
  vec3 mixed = clamp(${modes[mode]}, 0.0, 1.0);
  outColor = vec4(S.rgb * (1.0 - B.a) + B.rgb * (1.0 - S.a) + mixed * S.a * B.a, S.a + B.a * (1.0 - S.a));
}`;
export const blendKeys: readonly BlendMode[] = BLEND_MODES;

/** 直通，可带强度 */
export const copyShader = (): string => `${HEAD}
uniform sampler2D uTex; uniform float uAmount; uniform float uDither;
void main() { outColor = texture(uTex, vUv) * uAmount; if (uDither > 0.5) outColor = dither(outColor); }`;

/** 取素材：裁剪、旋转、翻转、转正，画到片段自己的坐标系 */
export const sourceShader = (): string => `${HEAD}${SAMPLE_GLSL}
uniform sampler2D uTex; uniform mat3 uSource;
void main() { vec2 uv = (uSource * vec3(vUv, 1.0)).xy; outColor = sampleArea(uTex, uv, dFdx(uv), dFdy(uv)); }`;

/** 降采样：四点均值；threshold > 0 时只留亮部，用于辉光 */
export const downShader = (): string => `${HEAD}
uniform sampler2D uTex; uniform float uThreshold;
void main() {
  vec2 px = 0.5 / vec2(textureSize(uTex, 0)); vec4 c = vec4(0.0);
  for (int i = 0; i < 4; i++) {
    vec4 s = texture(uTex, vUv + px * vec2(i & 1, i >> 1) * 2.0 - px);
    if (uThreshold > 0.0) { float m = max(s.r, max(s.g, s.b)); s.rgb *= smoothstep(uThreshold, 1.0, m); }
    c += s;
  }
  outColor = c * 0.25;
}`;
export const gaussShader = (): string => `${HEAD}
uniform sampler2D uTex; uniform vec2 uStep; uniform float uSigma;
void main() {
  vec4 sum = texture(uTex, vUv); float total = 1.0;
  for (float i = 1.0; i < 15.0; i += 2.0) {
    if (i > uSigma * 3.0 + 1.0) break;
    // 相邻两个采样合并为一次双线性采样
    float a = exp(-0.5 * i * i / (uSigma * uSigma)), b = exp(-0.5 * (i + 1.0) * (i + 1.0) / (uSigma * uSigma)), w = a + b, o = i + b / max(w, 1e-6);
    sum += (texture(uTex, vUv + uStep * o) + texture(uTex, vUv - uStep * o)) * w; total += 2.0 * w;
  }
  outColor = sum / total;
}`;

/** 色度抠图。按「在目标颜色方向上占了多少」判断，因此幕布的明暗不均与阴影也能抠净 */
export const keyShader = (): string => `${HEAD}${COMMON}
uniform sampler2D uTex; uniform vec3 uKey; uniform float uSimilarity; uniform float uSmoothness; uniform float uSpill;
vec2 chroma(vec3 c) { return vec2(dot(c, vec3(-0.1146, -0.3854, 0.5)), dot(c, vec3(0.5, -0.4542, -0.0458))); }
// 有多接近目标颜色：1 为幕布，0 以下为主体
float keyness(vec3 c) {
  vec2 k = chroma(uKey); float m = length(k);
  // 目标接近灰色时没有色相可依，退回按颜色距离判断
  return m > 0.08 ? (dot(chroma(c), k) / m - 0.75 * abs(dot(chroma(c), vec2(-k.y, k.x) / m))) / m : 1.0 - length(c - uKey) * 1.1;
}
float opaque(vec3 c) {
  float t = mix(0.96, 0.04, pow(uSimilarity, 0.7)), w = 0.02 + uSmoothness * 0.45;
  return 1.0 - smoothstep(t - w, t, keyness(c));
}
void main() {
  vec4 c = texture(uTex, vUv); vec2 px = 1.0 / vec2(textureSize(uTex, 0));
  if (c.a <= 0.0) { outColor = c; return; }
  float a = opaque(c.rgb / c.a) * 2.0;
  for (int i = 0; i < 4; i++) { vec4 s = texture(uTex, vUv + px * (i < 2 ? vec2(float(i) * 2.0 - 1.0, 0.0) : vec2(0.0, float(i) * 2.0 - 5.0))); a += opaque(s.rgb / max(s.a, 1e-4)); }
  a /= 6.0;
  vec3 rgb = c.rgb / c.a; vec2 k = chroma(uKey); float m = length(k);
  if (a > 0.0) {
    // 轮廓上的像素是主体与幕布的混合：按混入的比例减掉幕布颜色，同时变透明，不留暗绿的边。
    // 只处理紧挨着幕布的两个像素，主体内部的反光交给下面的去溢色
    // 接近程度随混入比例线性变化，附近最不像幕布的像素当作纯主体，由此算出比例
    float inside = 1.0, here = keyness(rgb), pure = min(here, 0.0);
    for (int i = 0; i < 8; i++) { float r = float(i) * PI * 0.25; vec4 s = texture(uTex, vUv + px * 2.0 * vec2(cos(r), sin(r))); vec3 n = s.rgb / max(s.a, 1e-4); inside = min(inside, opaque(n)); pure = min(pure, keyness(n)); }
    float mixed = clamp((here - pure) / (1.0 - pure), 0.0, 0.85) * (1.0 - inside);
    rgb = sat3((rgb - uKey * mixed) / (1.0 - mixed)); a *= 1.0 - mixed;
  }
  if (m > 0.08) {
    // 去溢色：削去朝向目标颜色的色度分量，亮度不变
    float extra = max(0.0, dot(chroma(rgb), k) / m) * uSpill * mix(1.0, 1.25, 1.0 - a); vec2 d = -k / m * extra;
    rgb += vec3(1.5748 * d.y, -0.1873 * d.x - 0.4681 * d.y, 1.8556 * d.x);
  }
  outColor = vec4(sat3(rgb), 1.0) * (a * c.a);
}`;

/** 应用抠像遮罩。uMatte 已按羽化与扩张模糊过 */
export const matteShader = (): string => `${HEAD}${COMMON}
uniform sampler2D uTex; uniform sampler2D uMatte; uniform mat3 uSource; uniform float uCenter; uniform float uWidth; uniform float uInvert;
void main() {
  float m = texture(uMatte, (uSource * vec3(vUv, 1.0)).xy).r, a = uWidth <= 0.0 ? m : smoothstep(uCenter - uWidth, uCenter + uWidth, m);
  outColor = texture(uTex, vUv) * mix(a, 1.0 - a, uInvert);
}`;

/** 描边：沿图层自身的透明轮廓向外扩展。0 实线 1 虚线 2 发光 */
export const outlineShader = (): string => `${HEAD}${COMMON}
uniform sampler2D uTex; uniform vec2 uSize; uniform float uRadius; uniform vec4 uColor; uniform int uStyle;
void main() {
  vec4 c = texture(uTex, vUv); float reach = 0.0, glow = 0.0; const int N = 32;
  for (int ring = 1; ring <= 4; ring++) for (int i = 0; i < N; i++) {
    float r = float(ring) / 4.0, a = (float(i) + 0.5 * float(ring & 1)) / float(N) * TAU;
    float s = texture(uTex, vUv + vec2(cos(a), sin(a)) * uRadius * r / uSize).a;
    reach = max(reach, s); glow += s * (1.25 - r);
  }
  float o = smoothstep(0.35, 0.65, reach);
  if (uStyle == 1) { vec2 p = (vUv - 0.5) * uSize; float along = atan(p.y, p.x) * 0.16 * min(uSize.x, uSize.y) / max(uRadius, 1.0); o *= smoothstep(0.42, 0.5, abs(fract(along * 0.5) - 0.5) * 2.0); }
  if (uStyle == 2) o = pow(sat1(glow / float(N) / 1.15), 1.3);
  outColor = c + vec4(uColor.rgb, 1.0) * (uColor.a * o * (1.0 - c.a));
}`;
