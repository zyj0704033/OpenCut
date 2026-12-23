import { stereo, type SoundReader, type Stereo } from './constants.ts';
import { interpolate, reach } from './resample.ts';

/** 倒着读：位置 x 对应原声的 -x-1，于是倒放也表现为递增的时间轴 */
export class ReversedSound implements SoundReader {
  private readonly base: SoundReader;
  constructor(base: SoundReader) { this.base = base; }
  ensure(from: number, to: number): Promise<void> { return this.base.ensure(-to, -from); }
  read(position: number, n: number, out: Stereo, at: number): void {
    const [l, r] = out, a: Stereo = [l.subarray(at, at + n), r.subarray(at, at + n)];
    this.base.read(-position - n, n, a, 0);
    a[0].reverse(); a[1].reverse();
  }
}

/** 顺序产出时间线上的声音 */
export interface Stage { pull(n: number): Promise<Stereo> }

const HOP = 1200, SEARCH = 480, COARSE = 4;
const HANN = Float32Array.from({ length: HOP * 2 }, (_, i) => 0.5 - 0.5 * Math.cos((Math.PI * i) / HOP));

/**
 * 保持音调的变速（WSOLA）与变调。map 给出输出采样 t 对应的素材位置（递增），每个颗粒都按它重新定位，
 * 因此曲线变速、任意起播点都不会累积误差，偏差始终小于 SEARCH（10ms）。
 * pitch 为频率倍数：先以 1/pitch 的速度拉伸，再重采样回原时长。
 */
export class StretchStage implements Stage {
  private readonly source: SoundReader; private readonly map: (t: number) => number; private readonly pitch: number;
  private t: number;
  private grain: number;
  private previous: number | null = null;
  /** 拉伸后的信号，base 为首个采样的位置；ready 之前为最终结果 */
  private y = stereo(0); private base: number; private ready: number;
  constructor(source: SoundReader, map: (t: number) => number, start: number, pitch = 1) {
    this.source = source; this.map = map; this.pitch = pitch; this.t = start;
    this.grain = Math.floor((start * pitch - reach(pitch)) / HOP) - 1;
    this.base = this.grain * HOP; this.ready = this.base;
  }
  async pull(n: number): Promise<Stereo> {
    const { pitch } = this, margin = pitch === 1 ? 0 : reach(pitch);
    const u0 = this.t * pitch - margin, u1 = (this.t + n) * pitch + margin;
    // 首个颗粒的左半边不完整，因此至少多算一个
    const lastGrain = Math.ceil(u1 / HOP), room = HOP * 2 + SEARCH * 2;
    if (lastGrain >= this.grain) await this.source.ensure(Math.floor(this.map(((this.grain - 1) * HOP) / pitch)) - room, Math.ceil(this.map((lastGrain * HOP) / pitch)) + room);
    this.trim(Math.floor(u0) - 1);
    while (this.grain <= lastGrain) this.add();
    const out = stereo(n);
    if (pitch === 1) for (const c of [0, 1] as const) out[c].set(this.y[c].subarray(this.t - this.base, this.t - this.base + n));
    else { const t0 = this.t; interpolate(this.y, (i) => (t0 + i) * pitch - this.base, pitch, n, out, 0); }
    this.t += n;
    return out;
  }
  private trim(from: number): void {
    const drop = Math.min(from, this.ready) - this.base;
    if (drop < 48000 && drop < this.y[0].length) return;
    this.y = [this.y[0].slice(Math.max(0, drop)), this.y[1].slice(Math.max(0, drop))]; this.base += Math.max(0, drop);
  }
  private add(): void {
    const ideal = this.map((this.grain * HOP) / this.pitch) - HOP, natural = this.previous === null ? null : this.previous + HOP;
    const start = natural === null ? Math.round(ideal) : Math.abs(ideal - natural) < 1.5 ? natural : this.align(Math.round(ideal), natural);
    const piece = stereo(HOP * 2);
    this.source.read(start, HOP * 2, piece, 0);
    const at = (this.grain - 1) * HOP - this.base, need = at + HOP * 2;
    if (need > this.y[0].length) this.y = this.y.map((old) => { const next = new Float32Array(need + 48000); next.set(old); return next; }) as Stereo;
    for (const c of [0, 1] as const) { const y = this.y[c], p = piece[c]; for (let i = Math.max(0, -at); i < HOP * 2; i++) y[at + i]! += p[i]! * HANN[i]!; }
    this.previous = start; this.ready = this.grain * HOP; this.grain++;
  }
  /** 在理想位置附近找与上一颗粒自然延续最相似的起点，避免拼接处相位抵消 */
  private align(ideal: number, natural: number): number {
    const reference = this.mono(natural, HOP), field = this.mono(ideal - SEARCH, HOP + SEARCH * 2);
    const score = (offset: number, step: number) => {
      let dot = 0, energy = 1e-6;
      for (let i = 0; i < HOP; i += step) { const x = field[offset + i]!; dot += x * reference[i]!; energy += x * x; }
      // 静音或难分高下时优先不偏移
      return dot / Math.sqrt(energy) - 1e-4 * Math.abs(offset - SEARCH) / SEARCH;
    };
    let best = SEARCH, top = score(SEARCH, COARSE);
    for (let o = 0; o <= SEARCH * 2; o += COARSE) { const s = score(o, COARSE); if (s > top) { top = s; best = o; } }
    const center = best;
    top = score(center, 1);
    for (let o = Math.max(0, center - COARSE + 1); o < Math.min(SEARCH * 2, center + COARSE); o++) { const s = score(o, 1); if (s > top) { top = s; best = o; } }
    return ideal - SEARCH + best;
  }
  private mono(at: number, n: number): Float32Array { const x = stereo(n); this.source.read(at, n, x, 0); for (let i = 0; i < n; i++) x[0][i]! += x[1][i]!; return x[0]; }
}

/** 音调随速度变化的变速，如磁带快进；速率恒为 1 时是原样拷贝 */
export class VarispeedStage implements Stage {
  private readonly source: SoundReader; private readonly map: (t: number) => number; private t: number;
  constructor(source: SoundReader, map: (t: number) => number, start: number) { this.source = source; this.map = map; this.t = start; }
  async pull(n: number): Promise<Stereo> {
    const out = stereo(n), size = 64;
    let a = this.map(this.t);
    const last = this.map(this.t + n), margin = reach(Math.max(1, ((last - a) / n) * 4));
    await this.source.ensure(Math.floor(a) - margin, Math.ceil(last) + margin);
    for (let i = 0; i < n; i += size) {
      const m = Math.min(size, n - i), b = this.map(this.t + i + m), step = (b - a) / m;
      if (Math.abs(step - 1) < 1e-9) this.source.read(Math.round(a), m, out, i);
      else {
        const pad = reach(step), from = Math.floor(a) - pad, piece = stereo(Math.ceil(b) + pad - from + 1), origin = a;
        this.source.read(from, piece[0].length, piece, 0);
        interpolate(piece, (k) => origin + k * step - from, step, m, out, i);
      }
      a = b;
    }
    this.t += n;
    return out;
  }
}
/** 把顺序产出的声音当作可读素材，供再次处理（只能向前读） */
export class StageSound implements SoundReader {
  private readonly stage: Stage; private buffer = stereo(0); private base: number;
  constructor(stage: Stage, start: number) { this.stage = stage; this.base = start; }
  async ensure(_from: number, to: number): Promise<void> {
    const end = this.base + this.buffer[0].length;
    if (to <= end) return;
    const more = await this.stage.pull(to - end), keep = Math.max(0, this.buffer[0].length - 96000);
    this.buffer = this.buffer.map((old, c) => { const next = new Float32Array(old.length - keep + more[0].length); next.set(old.subarray(keep)); next.set(more[c as 0 | 1], old.length - keep); return next; }) as Stereo;
    this.base += keep;
  }
  read(position: number, n: number, out: Stereo, at: number): void {
    const p = position - this.base, a = Math.max(0, -p), b = Math.min(n, this.buffer[0].length - p);
    for (const c of [0, 1] as const) { out[c].fill(0, at, at + n); if (b > a) out[c].set(this.buffer[c].subarray(p + a, p + b), at + a); }
  }
}
