import type { CurvePoint } from '@opencut/core';
import { sampleCurve } from './lut.ts';

type Rgb = [number, number, number];
/** 某一段色相的偏移：[色相度数, 饱和倍率, 明暗增量] */
type Band = [hue: number, saturation: number, lightness: number];
/** 偏色：[色相 0..360, 强度 0..1] */
type Tint = [hue: number, amount: number];

/** 滤镜配方。按字段声明顺序作用，最后烘焙成三维查找表；颗粒、暗角、柔光在着色器中完成 */
export interface FilterRecipe {
  exposure?: number;
  /** 正为暖，负为冷 */
  warmth?: number;
  /** 正为洋红，负为绿 */
  magenta?: number;
  /** 按色相段调整：红橙黄绿青蓝紫 */
  bands?: Partial<Record<'red' | 'orange' | 'yellow' | 'green' | 'cyan' | 'blue' | 'purple', Band>>;
  /** 黑白混合比例；给出即转为单色 */
  mono?: Rgb;
  saturation?: number;
  /** 负为降低，正为增强 S 形对比 */
  contrast?: number;
  curve?: [number, number][];
  red?: [number, number][]; green?: [number, number][]; blue?: [number, number][];
  /** 分离色调 */
  shadow?: Tint; middle?: Tint; highlight?: Tint;
  /** 暗部抬起 / 亮部压低 */
  fade?: number; roll?: number;
  /** 双色映射：暗部色、亮部色、强度 */
  duotone?: [string, string, number];
  grain?: number; vignette?: number; glow?: number;
}

const lum = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const pts = (list: [number, number][]): CurvePoint[] => list.map(([x, y]) => ({ x, y }));
function hsv(h: number, s: number, v: number): Rgb { const f = (n: number) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); }; return [f(5), f(3), f(1)]; }
function toHsv(c: Rgb): Rgb {
  const v = Math.max(...c), d = v - Math.min(...c);
  const h = d < 1e-6 ? 0 : v === c[0] ? ((c[1] - c[2]) / d + 6) % 6 : v === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4;
  return [h * 60, v > 0 ? d / v : 0, v];
}
const hex = (s: string): Rgb => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255) as Rgb;
const CENTERS: [keyof NonNullable<FilterRecipe['bands']>, number][] = [['red', 0], ['orange', 30], ['yellow', 60], ['green', 120], ['cyan', 180], ['blue', 225], ['purple', 290], ['red', 360]];

/** 加上偏色而不改变亮度 */
function tint(c: Rgb, [hue, amount]: Tint, weight: number): Rgb {
  const t = hsv(hue, 1, 1), l = lum(t), k = amount * weight;
  return [c[0] + (t[0] - l) * k, c[1] + (t[1] - l) * k, c[2] + (t[2] - l) * k];
}

export function applyRecipe(r: FilterRecipe, input: Rgb): Rgb {
  let c = input;
  if (r.exposure) { const g = 2 ** r.exposure; c = c.map((v) => (v * g) / (1 + v * (g - 1))) as Rgb; }
  if (r.warmth) c = [c[0] * (1 + r.warmth * 0.2), c[1] * (1 + r.warmth * 0.02), c[2] * (1 - r.warmth * 0.25)];
  if (r.magenta) c = [c[0] * (1 + r.magenta * 0.1), c[1] * (1 - r.magenta * 0.13), c[2] * (1 + r.magenta * 0.1)];
  if (r.bands) {
    const [h, s, v] = toHsv(c.map(clamp) as Rgb), chroma = smooth(0.03, 0.22, s * v);
    let i = 0; while (i < CENTERS.length - 2 && h >= CENTERS[i + 1]![1]) i++;
    const [ka, ha] = CENTERS[i]!, [kb, hb] = CENTERS[i + 1]!, t = smooth(0, 1, (h - ha) / (hb - ha)), a = r.bands[ka] ?? [0, 1, 0], b = r.bands[kb] ?? [0, 1, 0];
    const mix = (n: 0 | 1 | 2) => a[n] * (1 - t) + b[n] * t, l = lum(c);
    let q = hsv((h + mix(0) * chroma + 360) % 360, s, v);
    const shift = l - lum(q), sat = 1 + (mix(1) - 1) * chroma, light = 1 + mix(2) * chroma;
    q = q.map((x) => (l + (x + shift - l) * sat) * light) as Rgb;
    c = q;
  }
  if (r.mono) { const l = c[0] * r.mono[0] + c[1] * r.mono[1] + c[2] * r.mono[2]; c = [l, l, l]; }
  if (r.saturation !== undefined) { const l = lum(c); c = c.map((v) => l + (v - l) * r.saturation!) as Rgb; }
  if (r.contrast) {
    const k = r.contrast;
    c = c.map((v) => { const x = clamp(v), s = x < 0.5 ? 0.5 * (2 * x) ** 2.4 : 1 - 0.5 * (2 - 2 * x) ** 2.4; return k > 0 ? x + (s - x) * k : x + (0.5 - x) * -k * 0.6; }) as Rgb;
  }
  c = c.map(clamp) as Rgb;
  if (r.curve) { const p = pts(r.curve); c = c.map((v) => sampleCurve(p, v)) as Rgb; }
  for (const [i, k] of (['red', 'green', 'blue'] as const).entries()) if (r[k]) c[i as 0 | 1 | 2] = sampleCurve(pts(r[k]), c[i as 0 | 1 | 2]);
  const l = lum(c);
  if (r.shadow) c = tint(c, r.shadow, (1 - l) ** 1.8 * (0.35 + 0.65 * smooth(0, 0.18, l)));
  if (r.middle) c = tint(c, r.middle, 4 * l * (1 - l));
  if (r.highlight) c = tint(c, r.highlight, l ** 1.6 * (0.45 + 0.55 * smooth(0, 0.25, 1 - l)));
  const lift = r.fade ?? 0, roll = r.roll ?? 0;
  if (lift || roll) c = c.map((v) => lift + clamp(v) * (1 - lift - roll)) as Rgb;
  if (r.duotone) { const a = hex(r.duotone[0]), b = hex(r.duotone[1]), m = clamp(lum(c)); c = c.map((v, i) => v + (a[i]! + (b[i]! - a[i]!) * m - v) * r.duotone![2]) as Rgb; }
  return c.map(clamp) as Rgb;
}
/** 烘焙为 size³ 的查找表，RGBA，红色变化最快 */
export function bakeFilter(r: FilterRecipe, size: number): Float32Array {
  const out = new Float32Array(size ** 3 * 4);
  for (let b = 0, o = 0; b < size; b++) for (let g = 0; g < size; g++) for (let x = 0; x < size; x++, o += 4) {
    const c = applyRecipe(r, [x / (size - 1), g / (size - 1), b / (size - 1)]);
    out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 1;
  }
  return out;
}

const BW: Rgb = [0.2126, 0.7152, 0.0722];
export const FILTERS: Record<string, FilterRecipe> = {
  // 基础
  filter_clear: { exposure: 0.22, saturation: 1.16, contrast: 0.28, warmth: -0.06 },
  filter_vivid: { saturation: 1.55, contrast: 0.42, exposure: 0.1 },
  filter_bright: { exposure: 0.7, saturation: 1.05, contrast: 0.08, roll: 0.0, fade: 0.02 },
  filter_soft: { contrast: -0.32, saturation: 0.86, exposure: 0.28, fade: 0.05, glow: 0.22 },
  filter_deep: { exposure: -0.42, contrast: 0.6, saturation: 1.12, vignette: 0.18 },
  filter_pure: { saturation: 0.62, exposure: 0.36, contrast: 0.16, warmth: -0.14 },
  // 人像
  filter_cream: { exposure: 0.42, saturation: 0.86, contrast: -0.12, highlight: [44, 0.1], shadow: [20, 0.05], bands: { orange: [4, 0.86, 0.06], red: [6, 0.9, 0.04] }, fade: 0.04, glow: 0.16 },
  filter_peach: { exposure: 0.24, magenta: 0.42, warmth: 0.18, saturation: 1.06, highlight: [345, 0.12], bands: { red: [-6, 1.12, 0.05], orange: [-8, 1.05, 0.06] }, contrast: 0.06, glow: 0.1 },
  filter_porcelain: { exposure: 0.5, saturation: 0.7, warmth: -0.32, contrast: 0.12, highlight: [205, 0.07], bands: { orange: [0, 0.8, 0.12] } },
  filter_rosy: { magenta: 0.6, saturation: 1.02, middle: [340, 0.12], exposure: 0.16, contrast: 0.14, bands: { green: [-10, 0.6, 0], blue: [18, 0.8, 0] } },
  filter_honey: { warmth: 0.62, exposure: 0.18, contrast: 0.12, saturation: 0.98, highlight: [40, 0.16], shadow: [18, 0.08] },
  // 风景
  filter_blue_sky: { bands: { blue: [-10, 1.5, -0.04], cyan: [12, 1.45, -0.02], green: [4, 1.12, 0] }, contrast: 0.26, exposure: 0.14, saturation: 1.05 },
  filter_forest: { bands: { green: [18, 0.95, -0.14], yellow: [32, 0.8, -0.12], blue: [-16, 0.7, 0], orange: [0, 0.9, 0] }, shadow: [150, 0.14], contrast: 0.22, warmth: -0.08 },
  filter_autumn: { bands: { green: [-62, 1.18, 0.02], yellow: [-24, 1.3, 0], cyan: [-20, 0.6, 0], blue: [-8, 0.6, 0] }, warmth: 0.32, contrast: 0.2, highlight: [38, 0.1] },
  filter_golden_hour: { warmth: 0.8, highlight: [38, 0.3], shadow: [280, 0.08], saturation: 1.12, contrast: 0.12, glow: 0.24, exposure: 0.08 },
  filter_dusk: { shadow: [262, 0.3], highlight: [18, 0.26], saturation: 1.06, contrast: 0.14, bands: { blue: [24, 1.1, 0] }, exposure: -0.06 },
  filter_glacier: { warmth: -0.75, saturation: 0.72, contrast: 0.3, highlight: [195, 0.12], exposure: 0.24, bands: { orange: [0, 0.6, 0], red: [0, 0.7, 0] } },
  filter_tropical: { saturation: 1.3, bands: { blue: [-26, 1.35, 0.08], cyan: [-8, 1.35, 0.06], green: [-8, 1.2, 0.04] }, highlight: [48, 0.12], exposure: 0.24, contrast: 0.2 },
  // 复古胶片
  filter_warm_film: { warmth: 0.42, fade: 0.075, roll: 0.03, contrast: 0.24, saturation: 0.88, shadow: [170, 0.07], highlight: [42, 0.14], grain: 0.16, bands: { green: [-14, 0.78, 0], blue: [-14, 0.72, 0] } },
  filter_gold_200: { warmth: 0.55, contrast: 0.3, saturation: 1.14, highlight: [46, 0.2], shadow: [14, 0.09], fade: 0.035, grain: 0.2, bands: { green: [-22, 0.9, 0], blue: [-20, 0.8, -0.04] } },
  filter_portra: { exposure: 0.2, saturation: 0.82, contrast: 0.1, fade: 0.05, highlight: [36, 0.09], shadow: [188, 0.09], bands: { green: [-8, 0.66, 0.02], orange: [-2, 0.95, 0.05] }, grain: 0.12 },
  filter_fuji: { contrast: 0.2, saturation: 0.96, shadow: [155, 0.15], highlight: [330, 0.05], bands: { green: [16, 1.02, -0.05], blue: [-18, 0.88, 0] }, fade: 0.045, warmth: -0.1, grain: 0.12 },
  filter_polaroid: { fade: 0.13, roll: 0.05, contrast: -0.06, warmth: 0.2, saturation: 0.8, shadow: [215, 0.17], highlight: [52, 0.17], exposure: 0.2, vignette: 0.16 },
  filter_faded: { fade: 0.19, roll: 0.07, saturation: 0.56, contrast: 0.02, middle: [30, 0.04], grain: 0.16 },
  filter_seventies: { red: [[0, 0.1], [0.5, 0.6], [1, 0.98]], green: [[0, 0.04], [0.5, 0.48], [1, 0.9]], blue: [[0, 0.09], [0.5, 0.36], [1, 0.66]], saturation: 0.95, grain: 0.22, vignette: 0.22 },
  filter_hongkong: { contrast: 0.36, shadow: [172, 0.24], highlight: [22, 0.2], saturation: 1.22, bands: { red: [-4, 1.35, 0], green: [28, 0.9, -0.05], blue: [-24, 1, 0] }, fade: 0.04, grain: 0.14, glow: 0.18, vignette: 0.15 },
  filter_expired: { red: [[0, 0.02], [0.4, 0.5], [1, 1]], green: [[0, 0.1], [0.5, 0.52], [1, 0.88]], blue: [[0, 0.2], [0.5, 0.46], [1, 0.72]], contrast: 0.2, magenta: 0.25, grain: 0.32, vignette: 0.2 },
  // 影视级
  filter_cool_blue: { warmth: -0.5, shadow: [218, 0.24], highlight: [200, 0.05], saturation: 0.82, contrast: 0.32, exposure: -0.08, bands: { orange: [0, 0.85, 0] } },
  filter_teal_orange: { shadow: [188, 0.3], highlight: [28, 0.24], contrast: 0.34, saturation: 1.06, bands: { blue: [-32, 0.95, 0], green: [40, 0.6, 0], yellow: [-16, 1, 0], red: [10, 1.05, 0] } },
  filter_blockbuster: { contrast: 0.62, saturation: 0.76, shadow: [205, 0.18], highlight: [40, 0.09], vignette: 0.3, exposure: -0.1 },
  filter_bleach: { saturation: 0.32, contrast: 0.78, exposure: 0.1, middle: [205, 0.03], grain: 0.1 },
  filter_matrix: { bands: { red: [30, 0.5, 0], orange: [26, 0.6, 0], blue: [-60, 0.6, 0] }, middle: [118, 0.2], shadow: [140, 0.24], contrast: 0.42, saturation: 0.72, exposure: -0.12 },
  filter_mystery: { exposure: -0.55, warmth: -0.36, saturation: 0.5, contrast: 0.36, shadow: [200, 0.12], vignette: 0.42, fade: 0.025 },
  filter_romance: { shadow: [300, 0.14], highlight: [350, 0.16], exposure: 0.24, contrast: -0.06, saturation: 0.94, glow: 0.38, fade: 0.05 },
  filter_desert: { warmth: 0.72, saturation: 0.78, bands: { blue: [-48, 0.55, 0.06], cyan: [-40, 0.4, 0.06], green: [-46, 0.8, 0] }, contrast: 0.36, highlight: [42, 0.13], shadow: [26, 0.1] },
  // 美食
  filter_delicious: { warmth: 0.34, saturation: 1.3, exposure: 0.26, contrast: 0.2, bands: { red: [4, 1.2, 0.05], orange: [0, 1.15, 0.05], green: [-6, 1.12, 0.02] } },
  filter_fresh: { exposure: 0.42, bands: { green: [-6, 1.35, 0.1], yellow: [6, 1.15, 0.08], red: [0, 1.1, 0] }, warmth: -0.16, contrast: 0.12, saturation: 1.06 },
  filter_dessert: { exposure: 0.4, magenta: 0.22, saturation: 1.06, contrast: -0.1, highlight: [330, 0.08], shadow: [15, 0.1], fade: 0.03, glow: 0.14 },
  // 夜景
  filter_cyberpunk: { shadow: [236, 0.42], middle: [292, 0.26], highlight: [182, 0.2], saturation: 1.35, contrast: 0.32, bands: { yellow: [-70, 0.8, 0], orange: [-46, 1.15, 0], green: [54, 0.9, 0] } },
  filter_neon_night: { bands: { blue: [22, 1.5, 0], purple: [10, 1.4, 0], red: [-14, 1.4, 0], orange: [-24, 1.3, 0] }, shadow: [262, 0.24], highlight: [320, 0.12], contrast: 0.34, glow: 0.4 },
  filter_black_gold: { bands: { red: [20, 1.05, 0], orange: [6, 1.3, 0.02], yellow: [-16, 1.3, 0.02], green: [0, 0.05, -0.1], cyan: [0, 0.02, -0.15], blue: [0, 0.02, -0.2], purple: [0, 0.05, -0.15] }, contrast: 0.5, highlight: [42, 0.18] },
  filter_blue_hour: { shadow: [226, 0.34], middle: [220, 0.14], highlight: [34, 0.17], contrast: 0.2, saturation: 0.98, exposure: 0.06 },
  // 黑白
  filter_mono: { mono: BW, contrast: 0.2 },
  filter_noir: { mono: [0.4, 0.5, 0.1], contrast: 1, exposure: -0.22, vignette: 0.36, grain: 0.2 },
  filter_silver: { mono: [0.3, 0.6, 0.1], contrast: 0.12, exposure: 0.42, fade: 0.09, roll: 0.02, grain: 0.1 },
  filter_sepia: { mono: BW, contrast: 0.16, duotone: ['#1c0f06', '#ffeccb', 0.92], middle: [30, 0.1], fade: 0.03, vignette: 0.2 },
  filter_red_filter: { mono: [0.95, 0.2, -0.15], contrast: 0.55 },
  // 风格化
  filter_duo_pink_blue: { duotone: ['#14127a', '#ff9ec4', 0.94], contrast: 0.3 },
  filter_duo_teal_yellow: { duotone: ['#053b47', '#ffe25e', 0.94], contrast: 0.3 },
  filter_duo_red_black: { duotone: ['#0a0202', '#ff3b2f', 0.95], contrast: 0.5 },
  filter_infrared: { bands: { green: [-140, 1.1, 0.35], yellow: [-88, 1, 0.25], cyan: [20, 0.8, -0.2], blue: [-14, 0.9, -0.25] }, contrast: 0.22, exposure: 0.12, glow: 0.2 },
  filter_candy: { exposure: 0.32, saturation: 1.42, contrast: -0.16, fade: 0.06, shadow: [285, 0.2], highlight: [320, 0.08], bands: { blue: [-12, 1.05, 0.1], green: [30, 0.9, 0.1] } },
  filter_cross_process: { red: [[0, 0], [0.3, 0.2], [0.7, 0.86], [1, 1]], green: [[0, 0], [0.35, 0.32], [0.7, 0.82], [1, 1]], blue: [[0, 0.2], [0.5, 0.48], [1, 0.76]], saturation: 1.2 },
};
