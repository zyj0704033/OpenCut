import type { Stereo } from './constants.ts';

// Kaiser 窗 sinc 插值：32 抽头，通带平坦、镜像约 -80dB
const HALF = 16, STEPS = 512, BETA = 8;
const table = (() => {
  const bessel = (x: number) => { let sum = 1, term = 1; for (let k = 1; k < 24; k++) { term *= (x / (2 * k)) ** 2; sum += term; } return sum; };
  const t = new Float32Array(HALF * STEPS + 2), norm = bessel(BETA), pass = 0.94;
  for (let i = 0; i <= HALF * STEPS; i++) {
    const x = i / STEPS, w = bessel(BETA * Math.sqrt(1 - (x / HALF) ** 2)) / norm, a = Math.PI * x * pass;
    t[i] = (i ? Math.sin(a) / a : 1) * pass * w;
  }
  return t;
})();

/** 位置 position 处需要的左右采样余量。step 为每个输出采样前进的输入采样数 */
export const reach = (step: number): number => Math.ceil(HALF * Math.max(1, Math.min(8, step))) + 2;

/**
 * 从 source 按任意位置取样。positions 为输出采样 i 对应的输入位置（相对 source 开头，浮点），step 用于抗混叠：
 * 超过 1 时按比例降低截止频率（上限 8 倍，再快已听不出内容）。
 */
export function interpolate(source: readonly Float32Array[], position: (i: number) => number, step: number, n: number, out: readonly Float32Array[], at: number): void {
  const scale = 1 / Math.max(1, Math.min(8, step)), half = HALF / scale, length = source[0]!.length;
  for (let i = 0; i < n; i++) {
    const p = position(i), base = Math.floor(p);
    // 恰好落在采样点上且无需降频时直接取值，保证逐位一致
    if (scale === 1 && p === base) { for (let c = 0; c < source.length; c++) out[c]![at + i] = source[c]![base] ?? 0; continue; }
    const from = Math.max(0, Math.ceil(p - half)), to = Math.min(length - 1, Math.floor(p + half));
    let a = 0, b = 0;
    const l = source[0]!, r = source[1];
    for (let k = from; k <= to; k++) {
      const x = Math.abs(k - p) * scale * STEPS, j = x | 0, w = table[j]! + (table[j + 1]! - table[j]!) * (x - j);
      a += l[k]! * w; if (r) b += r[k]! * w;
    }
    out[0]![at + i] = a * scale; if (r) out[1]![at + i] = b * scale;
  }
}
/** 整段改变采样率 */
export function resample(source: readonly Float32Array[], from: number, to: number): Float32Array<ArrayBuffer>[] {
  if (from === to) return source.map((s) => s.slice() as Float32Array<ArrayBuffer>);
  const n = Math.round((source[0]!.length * to) / from), step = from / to, out = source.map(() => new Float32Array(n));
  interpolate(source, (i) => i * step, step, n, out, 0);
  return out;
}
/** 多声道下混为立体声（标准系数），单声道复制到两侧 */
export function toStereo(channels: Float32Array<ArrayBuffer>[]): Stereo {
  if (channels.length === 1) return [channels[0]!, channels[0]!.slice()];
  if (channels.length === 2) return [channels[0]!, channels[1]!];
  const [l, r, c, , sl, sr] = channels as [Float32Array, Float32Array, Float32Array, Float32Array?, Float32Array?, Float32Array?], n = l.length, k = Math.SQRT1_2;
  // 四声道为 前左右+后左右，没有中置
  const quad = channels.length === 4, out: Stereo = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) {
    const center = quad ? 0 : c[i]! * k;
    out[0][i] = (l[i]! + center + (quad ? c[i]! : sl?.[i] ?? 0) * k) * 0.6;
    out[1][i] = (r[i]! + center + (quad ? channels[3]![i]! : sr?.[i] ?? 0) * k) * 0.6;
  }
  return out;
}
