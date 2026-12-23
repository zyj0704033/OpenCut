/** 离线合成的基础部件。全部确定性：同样的输入得到同样的样本 */
export const SR = 48000;
export type Buf = Float32Array;
export const TAU = Math.PI * 2;
export const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
export const db = (v: number) => 10 ** (v / 20);
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function rng(seed: number): () => number {
  let s = (seed ^ 0x9e3779b9) >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const seedOf = (text: string): number => { let h = 2166136261; for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

/** 立体声总线 */
export class Bus {
  readonly l: Buf; readonly r: Buf;
  constructor(length: number) { this.l = new Float32Array(length); this.r = new Float32Array(length); }
  add(mono: Buf, at: number, gain: number, pan = 0): void {
    const a = (pan + 1) * Math.PI / 4, gl = gain * Math.cos(a) * Math.SQRT2, gr = gain * Math.sin(a) * Math.SQRT2, n = Math.min(mono.length, this.l.length - at);
    for (let i = Math.max(0, -at); i < n; i++) { this.l[at + i]! += mono[i]! * gl; this.r[at + i]! += mono[i]! * gr; }
  }
  mix(other: Bus, gain: number): void { for (let i = 0; i < this.l.length; i++) { this.l[i]! += other.l[i]! * gain; this.r[i]! += other.r[i]! * gain; } }
  each(fn: (b: Buf) => void): this { fn(this.l); fn(this.r); return this; }
}

/** 状态变量滤波器（TPT），可逐样本改截止频率 */
export class Svf {
  private a = 0; private b = 0; private g = 0; private k = 1; private h = 0;
  low = 0; band = 0; high = 0;
  set(freq: number, q = 0.707): void { this.g = Math.tan(Math.PI * clamp(freq, 10, SR * 0.46) / SR); this.k = 1 / q; this.h = 1 / (1 + this.g * (this.g + this.k)); }
  run(x: number): void {
    this.high = (x - (this.g + this.k) * this.a - this.b) * this.h; this.band = this.g * this.high + this.a; this.a = this.g * this.high + this.band;
    this.low = this.g * this.band + this.b; this.b = this.g * this.band + this.low;
  }
}
export function lowpass(b: Buf, freq: number, q = 0.707): void { const f = new Svf(); f.set(freq, q); for (let i = 0; i < b.length; i++) { f.run(b[i]!); b[i] = f.low; } }
export function highpass(b: Buf, freq: number, q = 0.707): void { const f = new Svf(); f.set(freq, q); for (let i = 0; i < b.length; i++) { f.run(b[i]!); b[i] = f.high; } }
export function bandpass(b: Buf, freq: number, q = 1): void { const f = new Svf(); f.set(freq, q); for (let i = 0; i < b.length; i++) { f.run(b[i]!); b[i] = f.band / q; } }
/** 峰值均衡 */
export function peak(b: Buf, freq: number, q: number, gainDb: number): void { const f = new Svf(), k = db(gainDb) - 1; f.set(freq, q); for (let i = 0; i < b.length; i++) { f.run(b[i]!); b[i]! += (f.band / q) * k; } }
export function shelf(b: Buf, freq: number, gainDb: number, high = false): void { const f = new Svf(), k = db(gainDb) - 1; f.set(freq); for (let i = 0; i < b.length; i++) { f.run(b[i]!); b[i]! += (high ? f.high : f.low) * k; } }
export const saturate = (b: Buf, drive: number): void => { const n = Math.tanh(drive); for (let i = 0; i < b.length; i++) b[i] = Math.tanh(b[i]! * drive) / n; };

/** 带限锯齿/方波的边沿修正 */
export function blep(t: number, dt: number): number { if (t < dt) { const x = t / dt; return x + x - x * x - 1; } if (t > 1 - dt) { const x = (t - 1) / dt; return x * x + x + x + 1; } return 0; }

export function adsr(t: number, dur: number, a: number, d: number, s: number, r: number): number {
  const on = (x: number) => (x < a ? x / a : s + (1 - s) * Math.exp(-(x - a) / Math.max(0.001, d / 3)));
  if (t < dur) return on(t);
  return on(dur) * Math.exp(-(t - dur) / Math.max(0.001, r / 4));
}

/** 八线反馈延迟网络混响 */
export function reverb(input: Bus, o: { time: number; damp?: number; pre?: number; size?: number }): Bus {
  const n = input.l.length, out = new Bus(n), size = o.size ?? 1, pre = Math.round((o.pre ?? 0.02) * SR);
  const lengths = [1559, 1801, 2137, 2473, 2861, 3253, 3659, 4111].map((x) => Math.round(x * size * (SR / 44100)));
  const lines = lengths.map((x) => new Float32Array(x)), at = new Int32Array(8), lp = new Float64Array(8), v = new Float64Array(8);
  const gain = lengths.map((x) => 10 ** ((-3 * x) / (o.time * SR))), damp = o.damp ?? 0.35;
  const ap = [347, 113, 641, 271].map((x) => new Float32Array(x)), api = new Int32Array(4);
  const diffuse = (x: number, k: number) => { const b = ap[k]!, i = api[k]!, y = b[i]! - 0.6 * x; b[i] = x + 0.6 * y; api[k] = (i + 1) % b.length; return y; };
  for (let i = 0; i < n; i++) {
    const l = i >= pre ? input.l[i - pre]! : 0, r = i >= pre ? input.r[i - pre]! : 0, a = diffuse(diffuse(l, 0), 1), b = diffuse(diffuse(r, 2), 3);
    let sum = 0;
    for (let k = 0; k < 8; k++) { const y = lines[k]![at[k]!]!; lp[k] = y + (lp[k]! - y) * damp; v[k] = lp[k]! * gain[k]!; sum += v[k]!; }
    out.l[i] = (v[0]! - v[2]! + v[4]! - v[6]! + v[1]! * 0.5) * 0.45; out.r[i] = (v[1]! - v[3]! + v[5]! - v[7]! + v[0]! * 0.5) * 0.45;
    sum *= 0.25;
    for (let k = 0; k < 8; k++) { lines[k]![at[k]!] = v[k]! - sum + (k & 1 ? b : a) * 0.5; at[k] = (at[k]! + 1) % lengths[k]!; }
  }
  return out.each((x) => highpass(x, 140));
}
/** 左右交替的回声 */
export function pingpong(input: Bus, seconds: number, feedback: number, tone = 3200): Bus {
  const n = input.l.length, out = new Bus(n), d = Math.round(seconds * SR), f1 = new Svf(), f2 = new Svf(); f1.set(tone); f2.set(tone);
  for (let i = d; i < n; i++) { f1.run((input.l[i - d]! + input.r[i - d]!) * 0.5 + out.r[i - d]! * feedback); f2.run(out.l[i - d]! * feedback); out.l[i] = f1.low; out.r[i] = f2.low * (1 / Math.max(0.3, feedback)) * 0.8; }
  return out;
}
export function chorus(bus: Bus, depth = 0.003, rate = 0.6, mix = 0.5): void {
  const n = bus.l.length, L = bus.l.slice(), R = bus.r.slice(), read = (b: Buf, x: number) => { if (x < 1) return 0; const i = Math.floor(x), f = x - i; return b[i]! + (b[i + 1]! - b[i]!) * f; };
  for (let i = 0; i < n; i++) { const w = TAU * rate * (i / SR), a = (0.012 + depth * Math.sin(w)) * SR, b = (0.015 + depth * Math.sin(w + 2)) * SR; bus.l[i] = L[i]! * (1 - mix * 0.4) + read(L, i - a) * mix; bus.r[i] = R[i]! * (1 - mix * 0.4) + read(R, i - b) * mix; }
}

/** 立体声联动压缩，用于总线粘合 */
export function compress(bus: Bus, thresholdDb: number, ratio: number, attack = 0.01, release = 0.15, makeupDb = 0): void {
  let env = 0; const a = Math.exp(-1 / (attack * SR)), r = Math.exp(-1 / (release * SR)), th = db(thresholdDb), up = db(makeupDb), k = 1 / ratio - 1;
  for (let i = 0; i < bus.l.length; i++) { const x = Math.max(Math.abs(bus.l[i]!), Math.abs(bus.r[i]!)), c = x > env ? a : r; env = x + (env - x) * c; const g = (env > th ? (env / th) ** k : 1) * up; bus.l[i]! *= g; bus.r[i]! *= g; }
}
/** 前视限幅，保证峰值不超过 ceiling */
export function limit(bus: Bus, ceiling: number, look = 0.004, release = 0.08): void {
  const n = bus.l.length, w = Math.round(look * SR), need = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = Math.max(Math.abs(bus.l[i]!), Math.abs(bus.r[i]!)); need[i] = x > ceiling ? ceiling / x : 1; }
  // 滑动最小值，再平滑：增益在峰值到来前已降到位
  const min = new Float32Array(n), q = new Int32Array(n); let head = 0, tail = 0;
  for (let i = 0; i < n + w; i++) { if (i < n) { while (tail > head && need[q[tail - 1]!]! >= need[i]!) tail--; q[tail++] = i; } const c = i - w; if (c >= 0) { while (q[head]! < c - w) head++; min[c] = need[q[head]!]!; } }
  const rel = 1 - Math.exp(-1 / (release * SR)); let g = 1, sum = 0; const hist = new Float32Array(w).fill(1); sum = w;
  const held = new Float32Array(n); for (let i = 0; i < n; i++) { g = min[i]! < g ? min[i]! : g + (min[i]! - g) * rel; held[i] = g; }
  for (let i = 0; i < n; i++) { const j = i % w; sum += held[i]! - hist[j]!; hist[j] = held[i]!; const k = Math.min(sum / w, need[i]!); bus.l[i]! *= k; bus.r[i]! *= k; }
}

/** 综合响度 LUFS（BS.1770，含门限） */
export function loudness(bus: Bus): number {
  const weigh = (x: Buf) => { const b = x.slice(); shelf(b, 1680, 4, true); highpass(b, 38, 0.5); return b; };
  const L = weigh(bus.l), R = weigh(bus.r), size = Math.round(0.4 * SR), hop = size >> 2, blocks: number[] = [];
  if (L.length < size) { let e = 0; for (let i = 0; i < L.length; i++) e += L[i]! ** 2 + R[i]! ** 2; return -0.691 + 10 * Math.log10(e / L.length + 1e-12); }
  for (let s = 0; s + size <= L.length; s += hop) { let e = 0; for (let i = s; i < s + size; i++) e += L[i]! ** 2 + R[i]! ** 2; blocks.push(e / size); }
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / Math.max(1, x.length), lufs = (e: number) => -0.691 + 10 * Math.log10(e + 1e-12);
  const gated = blocks.filter((e) => lufs(e) > -70), th = lufs(mean(gated)) - 10;
  return lufs(mean(gated.filter((e) => lufs(e) > th)));
}
export function peakOf(bus: Bus): number { let m = 0; for (let i = 0; i < bus.l.length; i++) m = Math.max(m, Math.abs(bus.l[i]!), Math.abs(bus.r[i]!)); return m; }
export const gainAll = (bus: Bus, g: number): void => { for (let i = 0; i < bus.l.length; i++) { bus.l[i]! *= g; bus.r[i]! *= g; } };
export function fadeEnds(bus: Bus, inS: number, outS: number): void {
  const n = bus.l.length, a = Math.round(inS * SR), b = Math.round(outS * SR);
  for (let i = 0; i < a && i < n; i++) { const g = i / a; bus.l[i]! *= g; bus.r[i]! *= g; }
  for (let i = 0; i < b && i < n; i++) { const g = Math.sin((i / b) * Math.PI / 2), j = n - 1 - i; bus.l[j]! *= g; bus.r[j]! *= g; }
}
