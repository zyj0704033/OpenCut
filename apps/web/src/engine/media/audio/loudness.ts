import { RATE, type Stereo } from './constants.ts';
import { filter, type Processor } from './effects.ts';

export const BLOCK_MS = 100;
const BLOCK = (RATE * BLOCK_MS) / 1000;
/** 目标响度：与主流短视频平台接近 */
const TARGET = -16, MAX_GAIN_DB = 24;

/** 标准给出的 48kHz 系数 */
const K_WEIGHTING = [
  { b0: 1.53512485958697, b1: -2.69169618940638, b2: 1.19839281085285, a1: -1.69065929318241, a2: 0.73248077421585 },
  { b0: 1, b1: -2, b2: 1, a1: -1.99004745483398, a2: 0.99007225036621 },
];

/** ITU-R BS.1770 计权能量，每 100ms 一个值；可据此立即求出任意区间的响度 */
export class EnergyMeter {
  readonly energies: number[] = [];
  private readonly weight: Processor = filter(...K_WEIGHTING);
  private sum = 0; private count = 0;
  /** 会改写传入的数据 */
  push(block: Stereo): void {
    this.weight(block);
    const [l, r] = block;
    for (let i = 0; i < l.length; i++) { this.sum += l[i]! * l[i]! + r[i]! * r[i]!; if (++this.count === BLOCK) this.close(); }
  }
  finish(): void { if (this.count > BLOCK / 2) this.close(); }
  private close(): void { this.energies.push(this.sum / this.count); this.sum = 0; this.count = 0; }
}
const lufs = (energy: number) => -0.691 + 10 * Math.log10(energy);

/** 双门限综合响度（LUFS）；静音返回 null */
export function integratedLoudness(energies: ArrayLike<number>, fromMs = 0, toMs = Infinity): number | null {
  const a = Math.max(0, Math.floor(fromMs / BLOCK_MS)), b = Math.min(energies.length, Math.max(a + 1, Math.ceil(toMs / BLOCK_MS))), windows: number[] = [];
  for (let i = a; i < b; i++) { const n = Math.min(4, b - a); if (i + n > b) break; let s = 0; for (let k = 0; k < n; k++) s += energies[i + k]!; windows.push(s / n); }
  const mean = (list: number[]) => list.reduce((x, y) => x + y, 0) / list.length;
  const loud = windows.filter((e) => e > 0 && lufs(e) > -70);
  if (!loud.length) return null;
  const threshold = lufs(mean(loud)) - 10, kept = loud.filter((e) => lufs(e) > threshold);
  return lufs(mean(kept.length ? kept : loud));
}
/** 把一段素材调到统一响度需要的增益 */
export function normalizeGain(energies: ArrayLike<number>, fromMs: number, toMs: number): number {
  const loudness = integratedLoudness(energies, fromMs, toMs);
  return loudness === null ? 1 : 10 ** (Math.min(MAX_GAIN_DB, TARGET - loudness) / 20);
}
