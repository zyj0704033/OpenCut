import { HSL_CHANNELS, type ColorAdjust, type FilterRef, type Wheels } from '@opencut/core';
import type { Device, Target, Uniforms } from './device.ts';
import { FILTERS, bakeFilter } from './filters.ts';
import { COMMON, HEAD } from './glsl.ts';
import { bakeCurves, type Lut } from './lut.ts';

/** 色相分区中心（度），与 HSL_CHANNELS 顺序一致；相邻分区线性过渡，任一色相的权重之和恒为 1 */
export const HUE_CENTERS = [0, 30, 60, 120, 180, 225, 275, 320] as const;

type Feature = 'BASIC' | 'DETAIL' | 'WHEELS' | 'CURVES' | 'HSL' | 'LUT1D' | 'LUT3D' | 'FILTER' | 'FINISH';

const shader = (features: readonly Feature[]) => (): string => `${HEAD}${features.map((f) => `#define ${f}\n`).join('')}${COMMON}
uniform sampler2D uTex; uniform vec2 uSize; uniform float uSeed;
uniform float uTemperature, uTint, uSaturation, uVibrance, uBrightness, uContrast, uExposure, uHighlights, uShadows, uWhites, uBlacks, uFade;
uniform float uSharpen, uClarity, uGrain, uVignette;
uniform sampler2D uSoft; uniform sampler2D uCurves; uniform vec3 uHsl[8]; uniform vec3 uLift, uGamma, uGain, uOffset;
uniform sampler2D uLut1; uniform sampler3D uLut3; uniform vec3 uLutMin, uLutMax; uniform float uLutSize, uLutAmount;
uniform sampler3D uFilter; uniform float uFilterAmount; uniform vec3 uFilterFinish; uniform sampler2D uGlow;
vec3 straight(vec2 uv) { vec4 c = texture(uTex, uv); return c.a > 0.0 ? c.rgb / c.a : vec3(0.0); }
vec3 sCurve(vec3 c, float k) { vec3 t = c - 0.5; return 0.5 + sign(t) * 0.5 * (1.0 - pow(1.0 - min(abs(t) * 2.0, 1.0), vec3(k))); }
vec3 look3(sampler3D t, vec3 c, float n) { return texture(t, (sat3(c) * (n - 1.0) + 0.5) / n).rgb; }
void main() {
  vec4 src = texture(uTex, vUv);
  if (src.a <= 0.0) { outColor = vec4(0.0); return; }
  vec3 c = src.rgb / src.a; float unit = min(uSize.x, uSize.y);
#ifdef DETAIL
  vec2 px = max(1.0, unit / 1080.0) / uSize;
  if (uGrain < 0.0) {
    // 负的颗粒：保边降噪
    vec3 sum = c; float total = 1.0;
    for (int i = 0; i < 16; i++) { float a = float(i) * 2.399963, r = sqrt(float(i) + 0.7) * 0.9; vec3 s = straight(vUv + vec2(cos(a), sin(a)) * r * px); vec3 d = s - c; float w = exp(-dot(d, d) * 60.0); sum += s * w; total += w; }
    c = mix(c, sum / total, -uGrain);
  }
  if (uSharpen != 0.0) {
    vec3 n = (straight(vUv + vec2(px.x, 0.0)) + straight(vUv - vec2(px.x, 0.0)) + straight(vUv + vec2(0.0, px.y)) + straight(vUv - vec2(0.0, px.y))) * 0.15
           + (straight(vUv + px) + straight(vUv - px) + straight(vUv + px * vec2(1.0, -1.0)) + straight(vUv - px * vec2(1.0, -1.0))) * 0.1;
    c = uSharpen > 0.0 ? c + clamp((c - n) * uSharpen * 2.6, -0.22, 0.22) : mix(c, n, -uSharpen);
  }
  if (uClarity != 0.0) {
    vec4 s = texture(uSoft, vUv); float l = luma(c), d = l - luma(s.rgb / max(s.a, 1e-4)), mid = 1.0 - pow(abs(l * 2.0 - 1.0), 2.0) * 0.7;
    c *= max(0.0, l + clamp(d * uClarity * 1.15, -0.25, 0.25) * mid) / max(l, 1e-3);
  }
#endif
#ifdef BASIC
  c = max(c, 0.0);
  float g = exp2(uExposure * 1.35); c = c * g / (1.0 + c * (g - 1.0));
  c *= vec3(1.0 + uTemperature * 0.24, 1.0 + uTemperature * 0.015, 1.0 - uTemperature * 0.27) * vec3(1.0 + uTint * 0.1, 1.0 - uTint * 0.15, 1.0 + uTint * 0.12);
  c += uBrightness * 0.26;
  c = sat3(c);
  c = uContrast >= 0.0 ? mix(c, sCurve(c, 2.6), uContrast * 0.8) : mix(c, vec3(0.5), -uContrast * 0.6);
  { float l = luma(c), hi = smoothstep(0.35, 0.95, l), lo = 1.0 - smoothstep(0.05, 0.6, l);
    float target = l + uHighlights * 0.24 * hi * (uHighlights > 0.0 ? 1.0 - l * 0.6 : 1.0) + uShadows * lo * (uShadows > 0.0 ? 0.24 * sqrt(l) + 0.02 : 0.55 * l);
    c = c * (max(target, 0.0) + 0.01) / (l + 0.01); }
  { float black = -uBlacks * 0.13, white = 1.0 - uWhites * 0.2; c = (c - black) / (white - black); }
  { float l = luma(c); c = l + (c - l) * (uSaturation >= 0.0 ? 1.0 + uSaturation * 1.1 : 1.0 + uSaturation);
    float s = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)), skin = 1.0 - 0.5 * smoothstep(0.0, 0.12, c.r - c.g) * smoothstep(0.0, 0.12, c.g - c.b);
    c = l + (c - l) * (1.0 + uVibrance * (uVibrance > 0.0 ? 1.3 * (1.0 - sat1(s * 1.2)) * skin : 0.85)); }
  c = uFade >= 0.0 ? c * (1.0 - 0.3 * uFade) + 0.17 * uFade : (c + 0.12 * uFade) / (1.0 + 0.12 * uFade);
#endif
#ifdef WHEELS
  c = max(c, 0.0); { float l = luma(sat3(c)); c += uLift * pow(1.0 - l, 2.0); }
  c = pow(max(c, 0.0), 1.0 / max(1.0 + uGamma, 0.15)) * (1.0 + uGain) + uOffset;
#endif
#ifdef CURVES
  { vec3 p = (sat3(c) * 255.0 + 0.5) / 256.0; c = vec3(texture(uCurves, vec2(p.r, 0.5)).r, texture(uCurves, vec2(p.g, 0.5)).g, texture(uCurves, vec2(p.b, 0.5)).b); }
#endif
#ifdef HSL
  c = sat3(c);
  { vec3 h = rgb2hsv(c), shift = vec3(0.0); float deg = h.x * 360.0;
    const float at[9] = float[9](${[...HUE_CENTERS, 360].map((x) => x.toFixed(1)).join(', ')});
    for (int i = 0; i < 8; i++) if (deg >= at[i] && deg < at[i + 1]) { float t = smoothstep(0.0, 1.0, (deg - at[i]) / (at[i + 1] - at[i])); shift = mix(uHsl[i], uHsl[(i + 1) % 8], t); }
    float chroma = h.y * h.z, weight = smoothstep(0.02, 0.16, chroma), l = luma(c);
    vec3 turned = hsv2rgb(vec3(fract(h.x + shift.x / 9.0 * weight), h.y, h.z));
    turned += l - luma(turned);
    float s = 1.0 + (shift.y > 0.0 ? shift.y * 1.2 : shift.y) * weight; turned = l + (turned - l) * s;
    c = turned * (1.0 + shift.z * 0.75 * weight * smoothstep(0.0, 0.5, chroma + 0.15)); }
#endif
  c = sat3(c);
#ifdef LUT1D
  { vec3 p = ((c - uLutMin) / (uLutMax - uLutMin) * (uLutSize - 1.0) + 0.5) / uLutSize; c = mix(c, vec3(texture(uLut1, vec2(p.r, 0.5)).r, texture(uLut1, vec2(p.g, 0.5)).g, texture(uLut1, vec2(p.b, 0.5)).b), uLutAmount); }
#endif
#ifdef LUT3D
  c = mix(c, look3(uLut3, (c - uLutMin) / (uLutMax - uLutMin), uLutSize), uLutAmount);
#endif
#ifdef FILTER
  { vec3 f = look3(uFilter, c, ${FILTER_SIZE.toFixed(1)});
    if (uFilterFinish.z > 0.0) { vec3 b = look3(uFilter, texture(uGlow, vUv).rgb, ${FILTER_SIZE.toFixed(1)}); f = mix(f, 1.0 - (1.0 - f) * (1.0 - b), uFilterFinish.z); }
    c = mix(sat3(c), f, uFilterAmount); }
#endif
#ifdef FINISH
  { vec2 p = (vUv - 0.5) * 2.0; float r = length(p * mix(vec2(1.0), uSize / unit, 0.35)), v = smoothstep(0.55, 1.65, r), amount = uVignette + uFilterFinish.y * uFilterAmount;
    c = amount >= 0.0 ? c * (1.0 - v * amount * 0.95) : mix(c, vec3(1.0), v * -amount * 0.9);
    float k = max(uGrain, 0.0) + uFilterFinish.x * uFilterAmount;
    if (k > 0.0) { vec2 q = vUv * uSize / max(1.0, unit / 800.0); float n = (noise(q + hash2(vec2(uSeed, 1.0)) * 500.0) + hash(floor(q) + uSeed) - 1.0), l = luma(c); c += n * k * 0.3 * (0.35 + 0.65 * (1.0 - abs(l * 2.0 - 1.0))); } }
#endif
  outColor = vec4(sat3(c), 1.0) * src.a;
}`;
export const FILTER_SIZE = 33;

const BASICS = ['temperature', 'tint', 'saturation', 'vibrance', 'brightness', 'contrast', 'exposure', 'highlights', 'shadows', 'whites', 'blacks', 'fade'] as const;
const capital = (s: string) => `u${s[0]!.toUpperCase()}${s.slice(1)}`;

/** 色相角 → 亮度为 0 的偏色方向 */
function tintVector(hue: number, amount: number): [number, number, number] {
  const f = (n: number) => { const k = (n + hue / 60) % 6; return 1 - Math.max(0, Math.min(k, 4 - k, 1)); };
  const rgb = [f(5), f(3), f(1)] as const, l = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return [(rgb[0] - l) * amount, (rgb[1] - l) * amount, (rgb[2] - l) * amount];
}
function wheelUniforms(w: Wheels): Uniforms | null {
  const make = (k: keyof Wheels, color: number, luma: number) => tintVector(w[k].hue, (w[k].strength / 100) * color).map((v) => v + (w[k].luma / 100) * luma);
  const all = { uLift: make('shadows', 0.35, 0.22), uGamma: make('midtones', 0.9, 0.7), uGain: make('highlights', 0.55, 0.45), uOffset: make('offset', 0.3, 0.25) };
  return Object.values(all).some((v) => v.some((x) => Math.abs(x) > 1e-5)) ? all : null;
}

export interface GradeInput { color: ColorAdjust | null; lut: { key: string; lut: Lut } | null; filter: FilterRef | null; /** 颗粒随时间变化 */ seed: number }

/** 调节 → LUT → 滤镜，一次绘制完成（中间不落 8 位，避免断层）。没有可做的事时返回 null */
export function grade(device: Device, blur: (source: Target, sigma: number, threshold?: number) => Target, source: Target, input: GradeInput, into?: Target): Target | null {
  const { color } = input, features = new Set<Feature>(), u: Uniforms = {};
  const unit = Math.min(source.width, source.height), extra: Target[] = [];
  if (color) {
    if (BASICS.some((k) => color[k] !== 0)) features.add('BASIC');
    for (const k of [...BASICS, 'sharpen', 'clarity', 'grain', 'vignette'] as const) u[capital(k)] = color[k] / 100;
    if (color.sharpen || color.clarity || color.grain < 0) {
      features.add('DETAIL');
      const soft = color.clarity ? blur(source, unit * 0.03) : source;
      if (soft !== source) extra.push(soft);
      u.uSoft = soft;
    }
    const wheels = color.wheels && wheelUniforms(color.wheels);
    if (wheels) { features.add('WHEELS'); Object.assign(u, wheels); }
    if (color.curves) { const { curves } = color; features.add('CURVES'); u.uCurves = device.data(`curves:${JSON.stringify(curves)}`, () => ({ size: [256, 1], pixels: bakeCurves(curves) })); }
    if (color.hsl && Object.values(color.hsl).some((s) => s.hue || s.saturation || s.lightness)) {
      features.add('HSL');
      u.uHsl = HSL_CHANNELS.flatMap((k, i) => { const s = color.hsl![k], span = ((HUE_CENTERS[(i + 1) % 8]! - HUE_CENTERS[i]! + 360) % 360) / 40; return [(s.hue / 100) * Math.max(1, span * 0.8), s.saturation / 100, s.lightness / 100]; });
    }
    if (color.grain > 0 || color.vignette) features.add('FINISH');
    if (input.lut && color.lut && color.lut.intensity > 0) {
      const { key, lut } = input.lut;
      features.add(lut.kind === '3d' ? 'LUT3D' : 'LUT1D');
      u[lut.kind === '3d' ? 'uLut3' : 'uLut1'] = device.data(`lut:${key}`, () => ({ size: lut.kind === '3d' ? [lut.size, lut.size, lut.size] : [lut.size, 1], pixels: lut.pixels }));
      Object.assign(u, { uLutMin: lut.min, uLutMax: lut.max, uLutSize: lut.size, uLutAmount: color.lut.intensity });
    }
  }
  const recipe = input.filter && input.filter.intensity > 0 ? FILTERS[input.filter.resourceId] : undefined;
  u.uFilterFinish = [0, 0, 0];
  if (recipe && input.filter) {
    features.add('FILTER');
    u.uFilter = device.data(`filter:${input.filter.resourceId}`, () => ({ size: [FILTER_SIZE, FILTER_SIZE, FILTER_SIZE], pixels: bakeFilter(recipe, FILTER_SIZE) }));
    u.uFilterAmount = input.filter.intensity;
    u.uFilterFinish = [recipe.grain ?? 0, recipe.vignette ?? 0, recipe.glow ?? 0];
    if (recipe.grain || recipe.vignette) features.add('FINISH');
    const glow = recipe.glow ? blur(source, unit * 0.022, 0.45) : source;
    if (glow !== source) extra.push(glow);
    u.uGlow = glow;
  }
  if (!features.size) { device.release(...extra); return null; }
  const list = [...features].sort(), out = into ?? device.acquire(source.width, source.height);
  device.pass(`grade:${list.join()}`, shader(list), out, { uFilterAmount: 0, uVignette: 0, uGrain: 0, ...u, uTex: source, uSize: [source.width, source.height], uSeed: input.seed });
  device.release(...extra);
  return out;
}
