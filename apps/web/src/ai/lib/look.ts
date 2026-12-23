/** 画面观感的量化：亮度分位、偏色、饱和度，均为 0..1 */
export interface Look { black: number; mid: number; white: number; /** 光源的红蓝差，正数偏暖 */ warmth: number; /** 正数偏洋红，负数偏绿 */ tint: number; saturation: number }
export type LookKey = 'exposure' | 'contrast' | 'highlights' | 'shadows' | 'temperature' | 'tint' | 'vibrance';
export type LookValues = Partial<Record<LookKey, number>>;

/**
 * 判断光源颜色时参考哪些像素。只按原图选一次：若每次试调后重选，把像素推出「近灰」范围也会显得偏色变小。
 */
export interface Reference { /** 各帧每像素的权重 */ weights: Float32Array[]; /** 参考的是近灰像素时为 1；几乎没有近灰像素、只能看亮部时为 0 */ trust: number }
export function pickReference(shots: readonly Uint8ClampedArray[]): Reference {
  const luma = (px: Uint8ClampedArray, i: number) => 0.2126 * px[i]! + 0.7152 * px[i + 1]! + 0.0722 * px[i + 2]!;
  let n = 0, count = 0;
  const neutral = shots.map((px) => {
    const w = new Float32Array(px.length / 4);
    for (let k = 0; k < w.length; k++) {
      const i = k * 4, max = Math.max(px[i]!, px[i + 1]!, px[i + 2]!), s = max ? (max - Math.min(px[i]!, px[i + 1]!, px[i + 2]!)) / max : 0, l = luma(px, i);
      n++;
      // 过曝和死黑没有颜色信息
      if (l > 12 && l < 240 && s < 0.26) { w[k] = Math.min(1, (0.26 - s) / 0.08); count += w[k]!; }
    }
    return w;
  });
  // 草地、纯色背景这类画面里没有灰色，无从判断光源，只能看亮部是否偏得离谱
  if (count >= n * 0.05) return { weights: neutral, trust: 1 };
  const all = shots.flatMap((px) => Array.from({ length: px.length / 4 }, (_, k) => luma(px, k * 4))).sort((a, b) => a - b), floor = (all[Math.floor(all.length * 0.98)] ?? 0) * 0.8;
  return { weights: shots.map((px) => Float32Array.from({ length: px.length / 4 }, (_, k) => { const l = luma(px, k * 4); return l < 240 && l > floor ? 1 : 0; })), trust: 0 };
}
export function measureLook(shots: readonly Uint8ClampedArray[], reference: Reference = pickReference(shots)): Look {
  const histogram = new Float64Array(256);
  let n = 0, saturation = 0, r = 0, g = 0, b = 0;
  for (const [f, px] of shots.entries()) for (let i = 0; i < px.length; i += 4) {
    const x = px[i]!, y = px[i + 1]!, z = px[i + 2]!, max = Math.max(x, y, z), w = reference.weights[f]![i / 4]!;
    histogram[Math.round(0.2126 * x + 0.7152 * y + 0.0722 * z)]!++; n++;
    saturation += max ? (max - Math.min(x, y, z)) / max : 0;
    r += x * w; g += y * w; b += z * w;
  }
  const at = (p: number) => { let s = 0; for (let i = 0; i < 256; i++) { s += histogram[i]!; if (s >= n * p) return i / 255; } return 1; };
  const cast = (v: number, limit: number) => (reference.trust ? v : Math.sign(v) * Math.max(0, Math.abs(v) - limit));
  return { black: at(0.02), mid: at(0.5), white: at(0.98), warmth: cast(g ? (r - b) / g : 0, 0.6), tint: cast(g ? ((r + b) / 2 - g) / g : 0, 0.25), saturation: saturation / (n || 1) };
}

/** 目标不是把每张图都调成一样，而是把明显的缺陷往合理范围内拉 */
const range = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const STEPS: { key: LookKey; probe: number; limit: number; error(l: Look): number }[] = [
  { key: 'exposure', probe: 25, limit: 70, error: (l) => range(l.mid, 0.36, 0.56) - l.mid },
  { key: 'temperature', probe: 20, limit: 50, error: (l) => range(l.warmth, -0.02, 0.07) - l.warmth },
  { key: 'tint', probe: 20, limit: 40, error: (l) => range(l.tint, -0.045, 0.045) - l.tint },
  { key: 'contrast', probe: 20, limit: 40, error: (l) => range(l.white - l.black, 0.66, 0.95) - (l.white - l.black) },
  { key: 'highlights', probe: -25, limit: 50, error: (l) => range(l.white, 0.8, 0.965) - l.white },
  { key: 'shadows', probe: 25, limit: 40, error: (l) => range(l.black, 0.015, 0.12) - l.black },
  { key: 'vibrance', probe: 20, limit: 40, error: (l) => range(l.saturation, 0.24, 0.55) - l.saturation },
];
/** 逐项试一小步、看效果、按比例修正，走两轮以抵消各项之间的影响 */
export async function solveLook(render: (values: LookValues) => Promise<Look>, strength: number, progress: (ratio: number) => void = () => undefined): Promise<LookValues> {
  const values: Record<LookKey, number> = { exposure: 0, contrast: 0, highlights: 0, shadows: 0, temperature: 0, tint: 0, vibrance: 0 };
  // 当前取值下的效果只量一次，改动后才更新
  let look = await render(values);
  for (let round = 0; round < 2; round++) for (const [i, s] of STEPS.entries()) {
    progress((round * STEPS.length + i) / (STEPS.length * 2));
    const now = s.error(look);
    if (Math.abs(now) < 0.004) continue;
    const tried = s.error(await render({ ...values, [s.key]: range(values[s.key] + s.probe, -100, 100) })), slope = (tried - now) / s.probe;
    // 该项对这张图不起作用
    if (Math.abs(slope) < 1e-5) continue;
    const next = range(values[s.key] - now / slope, -s.limit, s.limit);
    const result = await render({ ...values, [s.key]: next });
    if (Math.abs(s.error(result)) < Math.abs(now)) { values[s.key] = next; look = result; }
  }
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Math.round(v * strength)])) as LookValues;
}
